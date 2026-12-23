/** @jest-environment node */
const pushes: Array<{ user: string; title: string; body: string }> = []
const mails: Array<{ to: string; text: string }> = []
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: (user: string, title: string, body: string) => pushes.push({ user, title, body }) }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/setter-email', () => ({ getMailTransport: () => ({ sendMail: async (m: { to: string; text: string }) => void mails.push(m) }) }))
jest.mock('@/lib/crm-email-from', () => ({ getCrmEmailFrom: async () => 'Co <co@x.test>' }))

import { flushSchedulePush, notifyScheduleChange, sendDailySchedule, type ScheduleChange } from '@/lib/schedule-notices'
import { previewScheduleSends, sendSchedule } from '@/lib/schedule-send'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const NOW = new Date('2027-03-15T14:00:00Z') // Monday 10am New York
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000)

function setup() {
  const db = createFakeDb(
    {
      orgs: [{ id: 'o', name: 'Co', settings: {}, features: {} }],
      work_orders: ['w1', 'w2', 'w3'].map((id) => ({ id, org_id: 'o', job_id: null, property_id: null, service_plan_id: null, assigned_sub_id: 'app', scheduled_date: '2027-03-16', install_days: 1, status: 'scheduled' })),
      sub_contractors: [{ id: 'app', org_id: 'o', company_name: 'App Crew', scheduling_email: 'app@x.test' }, { id: 'noapp', org_id: 'o', company_name: 'Sub Co', scheduling_email: 'sub@x.test' }],
      crew_members: [{ org_id: 'o', sub_id: 'app', user_id: 'u1' }],
      schedule_notices: [],
      schedule_sends: [],
      notifications: [],
    },
    { unique: { schedule_sends: [['org_id', 'recipient_user_id', 'on_date', 'kind']] } }
  )
  const order = (id: string) => db.tables.work_orders.find((w) => w.id === id)!
  /** The writer's part: change the row, then call the one notify function. */
  const move = async (id: string, to: { crew?: string; day?: string }, at = NOW) => {
    const w = order(id)
    const change: ScheduleChange = { workOrderId: id, fromCrew: w.assigned_sub_id as string, fromDay: w.scheduled_date as string, toCrew: to.crew ?? (w.assigned_sub_id as string), toDay: to.day ?? (w.scheduled_date as string) }
    Object.assign(w, { assigned_sub_id: change.toCrew, scheduled_date: change.toDay })
    await notifyScheduleChange(db.client as never, 'o', 'office', change, at)
  }
  return { db, move, admin: db.client as never }
}

beforeEach(() => {
  pushes.length = 0
  mails.length = 0
  process.env.SMTP_HOST = 'smtp.test'
})

describe('app push: batched per person', () => {
  it('three drags give one push, after things are quiet', async () => {
    const { move, admin, db } = setup()
    await move('w1', { day: '2027-03-17' })
    await move('w2', { day: '2027-03-18' })
    await move('w1', { day: '2027-03-19' }, later(1))
    expect(await flushSchedulePush(admin, 'o', later(2))).toEqual({ sent: 0 })
    expect(await flushSchedulePush(admin, 'o', later(4))).toEqual({ sent: 1 })
    expect(pushes).toEqual([{ user: 'u1', title: 'Your schedule changed', body: '2 jobs moved.' }])
    await flushSchedulePush(admin, 'o', later(9))
    expect(pushes).toHaveLength(1)
    expect(db.tables.schedule_sends).toHaveLength(1)
  })
  it('Undo inside the window sends nothing', async () => {
    const { move, admin, db } = setup()
    await move('w1', { day: '2027-03-17' })
    await move('w1', { day: '2027-03-16' })
    await flushSchedulePush(admin, 'o', later(5))
    expect(pushes).toHaveLength(0)
    expect(db.tables.schedule_notices).toHaveLength(0)
    expect(db.tables.notifications).toHaveLength(0)
  })
  it('a change more than 7 days out shows in the app with no push', async () => {
    const { move, admin, db } = setup()
    db.tables.work_orders[0].scheduled_date = '2027-04-05'
    await move('w1', { day: '2027-04-07' })
    await flushSchedulePush(admin, 'o', later(5))
    expect(pushes).toHaveLength(0)
    expect(db.tables.notifications).toHaveLength(1)
  })
})

describe('crews without the app: only Send schedule', () => {
  it('nothing goes by itself; Send schedule sends once and says what changed', async () => {
    const { move, admin, db } = setup()
    await move('w1', { crew: 'noapp', day: '2027-03-17' })
    await flushSchedulePush(admin, 'o', later(5))
    await sendDailySchedule(admin, 'o', new Date('2027-03-17T10:05:00Z'))
    expect(mails).toHaveLength(0)

    const preview = await previewScheduleSends(admin, 'o', later(5))
    expect(preview).toEqual([{ subId: 'noapp', name: 'Sub Co', channel: 'email', to: 'sub@x.test', items: [{ id: 'w1', line: 'Added: A stop, Wed 3/17' }] }])
    const [first, second] = await Promise.all([sendSchedule(admin, 'o', 'office', preview, later(6)), sendSchedule(admin, 'o', 'office', preview, later(6))])
    expect([...first.sent, ...second.sent]).toEqual(['Sub Co'])
    expect(mails).toHaveLength(1)
    expect(db.tables.schedule_sends.filter((s) => s.kind === 'email')).toHaveLength(1)
    expect((await sendSchedule(admin, 'o', 'office', preview, later(7))).sent).toEqual([])
  })
})

describe('Send schedule sends exactly what was listed', () => {
  it('a change made after the list was read stays for the next list; one that moved again is not sent', async () => {
    const { move, admin, db } = setup()
    await move('w1', { crew: 'noapp', day: '2027-03-17' })
    await move('w2', { crew: 'noapp', day: '2027-03-17' })
    const listed = await previewScheduleSends(admin, 'o', later(5))
    await move('w2', { day: '2027-03-19' }, later(5))
    await move('w3', { crew: 'noapp', day: '2027-03-18' }, later(5))
    expect((await sendSchedule(admin, 'o', 'office', listed, later(6))).sent).toEqual(['Sub Co'])
    expect(mails).toHaveLength(1)
    expect(mails[0].text).toContain('Wed 3/17')
    expect(mails[0].text).not.toContain('3/18')
    expect(mails[0].text).not.toContain('3/19')
    expect(db.tables.schedule_notices.filter((r) => r.channel === 'send' && r.sub_id === 'noapp').map((r) => r.work_order_id).sort()).toEqual(['w2', 'w3'])
    // The same list again: nothing left that reads the same, so nothing goes twice.
    const again = await sendSchedule(admin, 'o', 'office', listed, later(7))
    expect(again.sent).toEqual([])
    expect(again.failed).toEqual([{ name: 'Sub Co', reason: 'Changed since you looked. Check the list and send again' }])
    expect(mails).toHaveLength(1)
  })
  it('a crew that was not listed gets nothing', async () => {
    const { move, admin } = setup()
    await move('w1', { crew: 'noapp', day: '2027-03-17' })
    expect((await sendSchedule(admin, 'o', 'office', [], later(6))).sent).toEqual([])
    expect(mails).toHaveLength(0)
  })
})

describe('daily overview', () => {
  it('one "Today" push at the company hour on a day with work, never twice', async () => {
    const { admin } = setup()
    const sixAm = new Date('2027-03-16T10:00:00Z')
    expect(await sendDailySchedule(admin, 'o', new Date('2027-03-16T09:00:00Z'))).toEqual({ sent: 0 })
    await sendDailySchedule(admin, 'o', sixAm)
    await sendDailySchedule(admin, 'o', new Date('2027-03-16T10:01:00Z'))
    expect(pushes).toEqual([{ user: 'u1', title: 'Today: 3 jobs', body: '3 jobs on your schedule.' }])
  })
})
