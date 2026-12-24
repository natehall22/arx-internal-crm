/** @jest-environment node */
/**
 * Today's "Fix it" rows, the cases a review found: a logged outcome clears its row, the headline counts what is shown, a failed
 * read is never "fixed", and each row opens something its viewer can use.
 */
import { loadCloserQueues, loadOwnerExceptions, withHeldQuotes } from '@/lib/today'
import { loggedCloseAppointmentIds, outcomeSpot } from '@/lib/data-health'
import { buildNeedsYouList } from '@/lib/needs-you-strip'
import { listCap, withEveryRow } from '@/lib/list-cap'
import { noteFailedRead, trackFailedReads, watchReads } from '@/lib/read-watch'
import type { Queue } from '@/lib/today'

const appt = (id: string, type: string, opportunity: string | null = 'op-1') => ({ id, address_text: `${id} Oak St`, scheduled_for: '2026-12-20T15:00:00Z', opportunity_id: opportunity, lead_id: 'lead-1', appointment_type: type })

/** Every filter returns itself; a table answers with its rows (or its error). */
function fakeAdmin(tables: Record<string, unknown[] | 'fail'>) {
  const from = (table: string) => {
    const rows = tables[table] ?? []
    const result = rows === 'fail' ? { data: null, count: null, error: { message: 'down' } } : { data: rows, count: rows.length, error: null }
    const chain: unknown = new Proxy({}, {
      get: (_t, prop) => {
        if (prop === 'then') return (ok: (r: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(result).then(ok, bad)
        if (prop === 'single' || prop === 'maybeSingle') return () => Promise.resolve({ data: rows === 'fail' ? null : rows[0] ?? null, error: result.error })
        return () => chain
      },
    })
    return chain
  }
  return { from } as never
}

/** The close row a submit leaves: which calendar time it was for, and when it was saved. */
const logged = (id: string, forTime = '2026-12-20T15:00:00+00:00', at = '2026-12-20T16:00:00Z') => ({ scheduled_appointment_id: id, scheduled_for: forTime, outcome_submitted_at: at })

describe('an outcome counts for the time it was logged against', () => {
  const now = [appt('a1', 'close')] // on the calendar for Dec 20, 15:00Z
  const isLogged = async (row: ReturnType<typeof logged>) => (await loggedCloseAppointmentIds(fakeAdmin({ close_appointments: [row] }), 'o1', now)).has('a1')
  it('logged after the time: cleared', async () => expect(await isLogged(logged('a1'))).toBe(true))
  it('logged a few minutes early (rep arrived early): cleared', async () => expect(await isLogged(logged('a1', '2026-12-20T15:00:00+00:00', '2026-12-20T14:50:00Z'))).toBe(true))
  it('"not home", then moved to a new date: asked again', async () => expect(await isLogged(logged('a1', '2026-12-18T15:00:00+00:00', '2026-12-18T15:30:00Z'))).toBe(false))
  it('moved to later the same day: asked again', async () => expect(await isLogged(logged('a1', '2026-12-20T10:00:00+00:00', '2026-12-20T10:30:00Z'))).toBe(false))
})

describe('a logged outcome clears its row', () => {
  const past = [appt('a1', 'close'), appt('a2', 'inspection')]
  const ids = (qs: Queue[], id: string) => qs.find((q) => q.id === id)?.items.map((i) => i.id) ?? []

  it('closer: listed until the outcome form has saved, then gone (the appointment’s status never changes)', async () => {
    const before = await loadCloserQueues(fakeAdmin({ scheduled_appointments: past }), 'o1', 'u1')
    expect(ids(before, 'outcomes-to-log')).toEqual(['a1', 'a2'])
    const after = await loadCloserQueues(fakeAdmin({ scheduled_appointments: past, close_appointments: [logged('a1')] }), 'o1', 'u1')
    expect(ids(after, 'outcomes-to-log')).toEqual(['a2'])
    expect(after.find((q) => q.id === 'outcomes-to-log')?.count).toBe(1)
  })

  it('owner: the same rule', async () => {
    const after = await loadOwnerExceptions(fakeAdmin({ scheduled_appointments: past, close_appointments: [logged('a1')] }), 'o1')
    expect(ids(after, 'no-outcome')).toEqual(['a2'])
  })
})

describe('where a past appointment goes', () => {
  it('an insurance call never lands on a form that can mark the deal won or lost', () => {
    for (const type of ['insurance_call', 'insurance_follow_up']) {
      expect(outcomeSpot(appt('a1', type))).toEqual({ log: false, href: '/opportunities/op-1' })
    }
    expect(outcomeSpot(appt('a1', 'close'))?.href).toBe('/appointments/close-feedback?scheduled_appointment_id=a1&opportunity_id=op-1')
  })
  it('no deal and no form of its own: not listed', () => {
    expect(outcomeSpot(appt('a1', 'insurance_call', null))).toBeNull()
    expect(outcomeSpot(appt('a1', 'close', null))).toBeNull()
    expect(outcomeSpot(appt('a1', 'inspection', null))?.log).toBe(true)
  })
})

describe('the list', () => {
  const list = (over: Partial<Parameters<typeof buildNeedsYouList>[0]>) => buildNeedsYouList({ queues: [], health: null, strip: [], caps: { edit: true, billing: true }, ...over })
  const item = (id: string, over = {}) => ({ id, title: id, detail: '', href: `/x/${id}`, ref: '', note: '', ...over })
  const queue = (id: string, items: ReturnType<typeof item>[]): Queue => ({ id, title: id, count: items.length, empty: '', items })

  it('the headline equals the rows that can be seen, including when visits are drawn in the schedule', () => {
    const l = list({ queues: [queue('todays-visits', [item('v1'), item('v2')]), queue('jobs-to-schedule', [item('j1')])], inSchedule: ['todays-visits'] })
    expect(l.total).toBe(l.rows.length)
    expect(l.total).toBe(1)
  })
  it('a reminder still opens the customer, job or lead it is about', () => {
    const [row] = list({ queues: [queue('reminders', [item('r1', { reminderId: 'r1', href: '/ops/jobs/j9' })])] }).rows
    expect(row.href).toContain('/ops/jobs/j9')
  })
  it('a held quote aims at the spot its page has', () => {
    const q = withHeldQuotes({ id: 'unsigned-proposals', title: 'Proposals', count: 0, empty: '', items: [] }, [{ proposalId: 'p1', customerName: 'Pat', proposalNumber: '7' }])
    expect(q.items[0].spots).toEqual(['quote:p1'])
  })
})

describe('a failed read is noted, whoever catches it', () => {
  it('an error answer marks the check as failed; a clean one does not', async () => {
    const ok = watchReads(fakeAdmin({ orgs: [{ id: 'o1' }] }))
    await (ok.client.from('orgs').select('id').eq('id', 'o1') as unknown as Promise<unknown>)
    expect(ok.failed()).toBe(false)
    const bad = watchReads(fakeAdmin({ orgs: 'fail' }))
    await (bad.client.from('orgs').select('id').eq('id', 'o1') as unknown as Promise<unknown>)
    expect(bad.failed()).toBe(true)
  })
  it('a reader with its own client reports to whoever is checking', async () => {
    expect((await trackFailedReads(async () => noteFailedRead())).failed).toBe(true)
    expect((await trackFailedReads(async () => 1)).failed).toBe(false)
  })
  it('the check reads past the page’s cap', async () => {
    expect(listCap(8)).toBe(8)
    expect(await withEveryRow(async () => listCap(8))).toBeGreaterThan(8)
  })
})

describe('who is shown what', () => {
  const list = (queues: Queue[], caps = { edit: true, billing: true }) => buildNeedsYouList({ queues, health: null, strip: [], caps })
  it('office staff without billing keep their overdue job invoices and jobs waiting on payment, as plain rows', () => {
    const queues: Queue[] = [
      { id: 'awaiting-payment', title: 'Waiting on payment', count: 1, empty: '', items: [{ id: 'j1', title: 'Pat', detail: '', href: '/ops/jobs/j1', ref: 'Job 1', note: '' }] },
      { id: 'unpaid-invoices', title: 'Unpaid', count: 1, empty: '', items: [{ id: 'i1', title: 'Dana', detail: '$50.00 owed', href: '/invoices/i1', ref: '', note: '', jobId: 'j2', overdue: true }] },
    ]
    const rows = list(queues, { edit: true, billing: false }).rows
    expect(rows.map((r) => r.action?.href.split('?')[0]).sort()).toEqual(['/ops/jobs/j1', '/ops/jobs/j2'])
  })
})

describe('an overdue invoice for office staff without billing', () => {
  const queues: Queue[] = [{ id: 'unpaid-invoices', title: 'Unpaid', count: 1, empty: '', items: [{ id: 'i1', title: 'Dana', detail: '$50.00 owed', href: '/invoices/i1/print', ref: '', note: '', jobId: 'j2', overdue: true }] }]
  const action = (canOpenInvoices: boolean) => buildNeedsYouList({ queues, health: null, strip: [], caps: { edit: true, billing: canOpenInvoices }, canOpenInvoices }).rows[0].action
  it('opens the job, not an invoice page that turns them away', () => {
    expect(action(false)?.href.split('?')[0]).toBe('/ops/jobs/j2')
    expect(action(false)?.label).toBe('Open job')
  })
})
