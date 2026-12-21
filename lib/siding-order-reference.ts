/**
 * Reference capture for future accuracy testing (no measuring happens here): when a siding material order goes out,
 * remember "measured squares vs ordered squares" on the job's measure report. One line in the report's notes, no migration:
 *   [Order reference] Measured 32.4 sq · Ordered 35 sq · PO 26-0141-A · 2026-12-21
 * The web strips the line from the notes box and shows it on the measure card; saves from the web keep it.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { calculateExteriorMeasureTotals } from '@/lib/exterior-measure'

export const REFERENCE_PREFIX = '[Order reference]'
const LINE_RE = /^\[Order reference\] Measured ([0-9.]+) sq · Ordered ([0-9.]+) sq(?: · PO ([^·\n]+?))?(?: · (\d{4}-\d{2}-\d{2}))?\s*$/m

export type SidingReference = { measuredSq: number; orderedSq: number; po: string | null; date: string | null }

const r1 = (n: number) => Math.round(n * 100) / 100

/** Sum of the siding lines of a PO that are quantified in squares ("32 sq · 8 bundles"). Null when none are. */
export function orderedSidingSquares(lines: ReadonlyArray<{ trade: string; qty: string | null }>): number | null {
  let total = 0
  let found = false
  for (const l of lines) {
    if (String(l.trade).toLowerCase() !== 'siding') continue
    const m = /^\s*([0-9]+(?:\.[0-9]+)?)\s*(?:sq|squares?)\b/i.exec(l.qty ?? '')
    if (!m) continue
    total += Number(m[1])
    found = true
  }
  return found ? r1(total) : null
}

export function formatReferenceLine(ref: SidingReference): string {
  return `${REFERENCE_PREFIX} Measured ${r1(ref.measuredSq)} sq · Ordered ${r1(ref.orderedSq)} sq${ref.po ? ` · PO ${ref.po}` : ''}${ref.date ? ` · ${ref.date}` : ''}`
}

export function parseReference(notes: string | null | undefined): SidingReference | null {
  const m = LINE_RE.exec(notes ?? '')
  if (!m) return null
  return { measuredSq: Number(m[1]), orderedSq: Number(m[2]), po: m[3]?.trim() || null, date: m[4] || null }
}

export function stripReference(notes: string | null | undefined): string {
  return (notes ?? '').split('\n').filter((l) => !l.startsWith(REFERENCE_PREFIX)).join('\n').replace(/\n+$/, '')
}

/** The notes with exactly one reference line (replacing any old one). */
export function withReference(notes: string | null | undefined, ref: SidingReference): string {
  const rest = stripReference(notes)
  return [rest, formatReferenceLine(ref)].filter(Boolean).join('\n')
}

/** A web save sends the notes box without the line: put the stored line back so a save never erases it. */
export function keepStoredReference(incomingNotes: string | null, storedNotes: string | null | undefined): string | null {
  if (incomingNotes !== null && incomingNotes.split('\n').some((l) => l.startsWith(REFERENCE_PREFIX))) return incomingNotes
  const stored = (storedNotes ?? '').split('\n').find((l) => l.startsWith(REFERENCE_PREFIX))
  if (!stored) return incomingNotes
  return [incomingNotes ?? '', stored].filter(Boolean).join('\n')
}

/**
 * Called after a supplier order for the job went out. Never throws (an order that left must not look failed). Does nothing
 * when the job has no siding measure, no walls, or the order has no siding squares. Leaves `updated_at` alone so an open
 * measure page is not forced to reload.
 */
export async function recordSidingOrderReference(
  admin: SupabaseClient,
  args: { orgId: string; jobId: string; lines: ReadonlyArray<{ trade: string; qty: string | null }>; poLabel: string | null; today: string }
): Promise<boolean> {
  try {
    const ordered = orderedSidingSquares(args.lines)
    if (ordered === null) return false
    const { data: report } = await admin
      .from('job_measure_reports')
      .select('id, notes, waste_percent')
      .eq('org_id', args.orgId)
      .eq('job_id', args.jobId)
      .maybeSingle()
    if (!report) return false
    const { data: walls } = await admin.from('job_measure_elevations').select('*').eq('org_id', args.orgId).eq('report_id', report.id)
    const { data: openings } = await admin.from('job_measure_openings').select('*').eq('org_id', args.orgId).eq('report_id', report.id)
    if (!walls || walls.length === 0) return false
    const byWall = new Map<string, Array<Record<string, unknown>>>()
    for (const o of (openings ?? []) as Array<Record<string, unknown>>) byWall.set(String(o.elevation_id), [...(byWall.get(String(o.elevation_id)) ?? []), o])
    const totals = calculateExteriorMeasureTotals(
      (walls as Array<Record<string, unknown>>).map((w) => ({
        ...(w as object),
        waste_percent: w.waste_percent == null ? Number(report.waste_percent) : Number(w.waste_percent),
        openings: byWall.get(String(w.id)) ?? [],
      }))
    )
    if (!(totals.siding_squares > 0)) return false
    const notes = withReference(report.notes as string | null, { measuredSq: totals.siding_squares, orderedSq: ordered, po: args.poLabel, date: args.today })
    const { error } = await admin.from('job_measure_reports').update({ notes }).eq('id', report.id).eq('org_id', args.orgId)
    return !error
  } catch {
    return false
  }
}
