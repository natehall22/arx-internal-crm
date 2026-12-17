import { NEEDS_GROUP_AFTER, queuesToNeeds } from '@/lib/needs-doing-pure'
import type { Queue } from '@/lib/today'

const item = (id: string, over: Partial<Queue['items'][number]> = {}) => ({ id, title: `T-${id}`, detail: `D-${id}`, href: `/x/${id}`, ref: 'R', note: '', ...over })
const q = (id: string, items: Queue['items'], over: Partial<Queue> = {}): Queue => ({ id, title: `Q ${id}`, count: items.length, items, empty: 'none', ...over })

describe('Today as one ranked list', () => {
  it('every row Today showed before is still there, with its link and text', () => {
    const queues = [q('todays-visits', [item('a'), item('b')]), q('unpaid-invoices', [item('c')]), q('open-shifts', [item('d')]), q('my-reminders', [item('e', { reminderId: 'r1' })])]
    const n = queuesToNeeds(queues)
    expect(n.items.map((i) => i.queueItem?.id).sort()).toEqual(['a', 'b', 'c', 'd', 'e'])
    for (const i of n.items) {
      const orig = queues.flatMap((x) => x.items).find((x) => x.id === i.queueItem?.id)!
      expect([i.title, i.detail, i.action?.href]).toEqual([orig.title, orig.detail, orig.href])
    }
    expect(n.items.find((i) => i.queueItem?.id === 'e')?.action?.reminderId).toBe('r1')
  })

  it('ranks blocks-pay, then late, then today; keeps queue order inside a severity', () => {
    const n = queuesToNeeds([q('todays-visits', [item('a')]), q('unpaid-invoices', [item('b')]), q('open-shifts', [item('c')]), q('ai-changes', [item('d')])])
    expect(n.items.map((i) => i.queueItem?.id)).toEqual(['c', 'b', 'a', 'd'])
    expect(n.items.map((i) => i.severity)).toEqual(['blocks_pay', 'late', 'today', 'today'])
  })

  it('a queue that could not load is one "couldn’t load" row, never dropped', () => {
    const n = queuesToNeeds([q('unpaid-invoices', [], { count: 0, empty: 'Unpaid invoices couldn’t load. Try again.' })])
    expect(n.items).toHaveLength(1)
    expect(n.items[0]).toMatchObject({ kind: 'failed', title: 'Q unpaid-invoices: couldn’t load' })
  })

  it('an empty queue adds nothing; rows beyond the shown ones are counted per queue; upcoming stays apart', () => {
    const n = queuesToNeeds([q('crews-this-week', []), q('unsigned-proposals', [item('a')], { count: 9 }), q('my-reminders', [], { count: 0, upcoming: [item('u', { reminderId: 'r2' })] })])
    expect(n.items.map((i) => i.queueItem?.id)).toEqual(['a'])
    expect(n.more).toEqual([{ group: 'Q unsigned-proposals', count: 8 }])
    expect(n.upcoming.map((i) => i.queueItem?.id)).toEqual(['u'])
    expect(n.upcoming[0].severity).toBe('soon')
  })

  it('group headings are for long lists only', () => {
    expect(NEEDS_GROUP_AFTER).toBe(8)
  })
})

describe('dashboard cards that moved to Today reach the same people', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../needs-doing.ts'), 'utf8') as string

  it('visits left from earlier days + visits with no crew: ops and owner, service-plan companies, same category scope', () => {
    expect(src).toMatch(/const visitCardsOn = kind === 'ops' \|\| kind === 'owner'/)
    expect(src).toContain('visitsOn && visitCardsOn ? () => Promise.all([')
    expect(src).toMatch(/loadCarriedOverVisitsQueue\(admin, profile\.org_id, new Date\(\), undefined, categoryScopeOf\(profile\)\)/)
    expect(src).toMatch(/loadUnassignedVisitsQueue\(admin, profile\.org_id, new Date\(\), undefined, categoryScopeOf\(profile\)\)/)
    expect(src).toContain("loadFailedQueue('carried-over-visits'")
    expect(src).toContain("loadFailedQueue('unassigned-visits'")
    expect(src).toContain("loadFailedQueue('texts-waiting'")
    expect(src).toContain('...officeVisitQueues')
  })

  it('unanswered texts reach office staff (ops) company-wide without the owner-only link; owners keep them in the owner list', () => {
    expect(src).toMatch(/kind === 'ops' \? \(\) => loadSmsInboxQueue\(admin, profile\.org_id\)/)
    expect(src).toMatch(/href: ''/)
  })

  it('waiting leads: ops see the company-wide list, closers only their own', () => {
    expect(src).toMatch(/kind === 'ops' \? \{\} : \{ ownerUserId: profile\.id \}/)
  })

  it('the new rows appear as ordinary Today rows with their links', () => {
    const n = queuesToNeeds([q('carried-over-visits', [item('v1')]), q('unassigned-visits', [item('v2')]), q('texts-waiting', [item('t1', { href: '' })])])
    expect(n.items.map((i) => i.queueItem?.id).sort()).toEqual(['t1', 'v1', 'v2'])
  })
})
