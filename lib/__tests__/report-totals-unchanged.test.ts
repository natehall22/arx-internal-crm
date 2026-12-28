/**
 * Every starter report's numbers over one fixed set of records, pinned. The layout work (2026-12-28) changed labels and
 * screens only: the snapshot was written from the code BEFORE it. Labels are left out on purpose; numbers and groups are not.
 */
import { DATASETS } from '@/lib/reporting/catalog'
import { parseSpec } from '@/lib/reporting/report-spec'
import { runReport, type ReportContext } from '@/lib/reporting/run'
import { REPORT_TEMPLATES } from '@/lib/reporting/templates'

type Row = Record<string, unknown>
function db(tables: Record<string, Row[]>) {
  const from = (t: string) => {
    const preds: Array<(r: Row) => boolean> = []
    const get = () => (tables[t] ?? []).filter((r) => preds.every((p) => p(r))).map((r) => ({ ...r }))
    const q: any = {
      select: () => q, order: () => q, limit: () => q, or: () => q,
      eq: (k: string, v: unknown) => { preds.push((r) => r[k] === v); return q },
      neq: (k: string, v: unknown) => { preds.push((r) => r[k] !== v); return q },
      is: (k: string, v: unknown) => { preds.push((r) => (r[k] ?? null) === v); return q },
      in: (k: string, v: unknown[]) => { preds.push((r) => v.includes(r[k])); return q },
      gte: (k: string, v: string) => { preds.push((r) => String(r[k]) >= v); return q },
      lte: (k: string, v: string) => { preds.push((r) => String(r[k]) <= v); return q },
      lt: (k: string, v: string) => { preds.push((r) => String(r[k]) < v); return q },
      not: (k: string) => { preds.push((r) => (r[k] ?? null) !== null); return q },
      gt: (k: string, v: number) => { preds.push((r) => Number(r[k]) > v); return q },
      range: async (a: number, b: number) => ({ data: get().slice(a, b + 1), error: null }),
      maybeSingle: async () => ({ data: get()[0] ?? null, error: null }),
      then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: get(), error: null }).then(ok),
    }
    return q
  }
  return { from } as any
}

/** Six records per view, each column filled by its type; row i is different from row j in a fixed way. */
function fixtures(): Record<string, Row[]> {
  const out: Record<string, Row[]> = {}
  for (const ds of Object.values(DATASETS)) {
    const rows = (out[ds.view] ??= Array.from({ length: 6 }, (_, i): Row => ({ org_id: 'o1', [ds.idColumn]: `id${i}` })))
    rows.forEach((r, i) => {
      for (const c of ds.columns) {
        if (r[c.key] !== undefined) continue
        r[c.key] = c.type === 'money' ? (i + 1) * 1000 + c.key.length : c.type === 'number' ? i + 1 : c.type === 'bool' ? i % 2 === 0
          : c.type === 'date' ? `2026-${String(7 + i).padStart(2, '0')}-10` : `${c.key} ${i % 3}`
      }
      r[ds.dateColumn] ??= `2026-${String(7 + i).padStart(2, '0')}-10`
      r.status = i === 5 ? 'cancelled' : i % 2 ? 'complete' : 'in_progress'
    })
  }
  return out
}

const ctx: ReportContext = { orgId: 'o1', userId: 'u1', scope: 'all', finance: true, canExport: true, scopedUserIds: null }

it('every report gives the same numbers as before', async () => {
  const tables = fixtures()
  const all: Record<string, unknown> = {}
  for (const t of REPORT_TEMPLATES) {
    const parsed = parseSpec({ ...t.spec, date: { preset: 'all' } })
    if (!parsed.ok) throw new Error(`${t.key}: ${parsed.error}`)
    try {
      const r = await runReport(db(tables), ctx, parsed.spec)
      all[t.key] = { matched: r.matched, total: r.summary?.value ?? null, rows: r.rows.map((x) => r.columns.map((c) => x[c.key] ?? null)) }
    } catch (e) {
      all[t.key] = { error: (e as Error).message }
    }
  }
  expect(all).toMatchSnapshot()
})
