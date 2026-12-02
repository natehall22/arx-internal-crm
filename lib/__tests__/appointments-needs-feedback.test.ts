import { NO_FEEDBACK_TYPES, needsFeedback } from '@/lib/appointment-tiles'
import { applyNeedsFeedback } from '@/lib/appointments-scope'

// The tile count (needsFeedback) and the list filter (applyNeedsFeedback) must hold the same rows.
function recorder() {
  const calls: Array<[string, ...string[]]> = []
  const q: any = new Proxy({}, { get: (_t, name: string) => (...a: string[]) => { calls.push([name, ...a]); return q } })
  return { q, calls }
}
// Evaluate the recorded filter against a row the way Postgres would.
function matches(calls: Array<[string, ...string[]]>, row: { status: string; scheduled_for: string; appointment_type: string | null }) {
  return calls.every(([op, a, b]) => {
    if (op === 'lt') return Date.parse(row.scheduled_for) < Date.parse(b)
    if (op === 'eq') return (row as any)[a] === b
    if (op === 'or') {
      const m = /not\.in\.\((.*)\)/.exec(a)!
      const list = m[1].split(',')
      return a.includes('appointment_type.is.null') && (row.appointment_type === null || !list.includes(row.appointment_type))
    }
    return false
  })
}

it('tile rule and list filter agree on every kind of row', () => {
  const nowIso = '2026-01-14T17:00:00Z'
  const { q, calls } = recorder()
  applyNeedsFeedback(q, nowIso)
  for (const status of ['scheduled', 'completed', 'cancelled'])
    for (const when of ['2026-01-13T10:00:00Z', '2026-01-15T10:00:00Z'])
      for (const type of [null, 'inspection'].concat(Array.from(NO_FEEDBACK_TYPES)) as Array<string | null>) {
        const row = { status, scheduled_for: when, appointment_type: type }
        expect(matches(calls, row)).toBe(needsFeedback(row, Date.parse(nowIso)))
      }
})
