/**
 * Reference capture for future accuracy testing (no measuring happens here): when a siding material order goes out,
 * remember "measured squares vs ordered squares" on the job's measure report. One line in the report's notes, no migration:
 *   [Order reference] Measured 32.4 sq · Ordered 35 sq · PO 26-0141-A · 2026-12-21
 * The web strips the line from the notes box and shows it on the measure card; saves from the web keep it.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { calculateExteriorMeasureTotals } from '@/lib/exterior-measure'

export const REFERENCE_PREFIX = '[Order reference]'
const LINE_RE = /^\[Order reference\] Measured ([0-9.]+) sq · Ordered ([0-9.]+) sq(?: · POs ([^·\n]+?))?(?: · (\d{4}-\d{2}-\d{2}))?\s*$/m

/** `pos` = squares ordered per purchase order (a revised PO replaces its own entry; a second PO adds); `orderedSq` is their sum. */
export type SidingReference = { measuredSq: number; orderedSq: number; pos: Record<string, number>; date: string | null }

const r1 = (n: number) => Math.round(n * 100) / 100

/** A revision ("26-0141-A-R2") is the same PO as "26-0141-A". */
export const poKey = (label: string) => label.replace(/-R\d+$/i, '').replace(/[=,·\s]/g, '')

// The siding product lines themselves. Housewrap, soffit, trim, corners etc. are other siding-trade lines and never count.
const SIDING_PRODUCT = /\b(siding|lap|clapboard|shake|shingle panel|board\s*(?:&|and)\s*batten|vinyl|fiber\s*cement|hardie)\b/i
const NOT_SIDING_PRODUCT = /\b(?:house\s*wrap|housewrap|soffits?|fascias?|trim|j[-\s]?channel|corners?|flashing|nails?|caulk|sealants?|starters?|underlayment|accessor(?:y|ies)|vents?|gutters?|insulation|foam|furring|paint|primer|tape)\b/i
// "32 sq", "32.5 squares": squares only. "320 sq ft" is a floor-area count, not squares.
const SQUARES_QTY = /^\s*([0-9]+(?:\.[0-9]+)?)\s*(?:sq|squares?)\b(?!\.?\s*(?:ft|feet|foot)\b)/i

/** Sum of the siding PRODUCT lines of a PO quantified in squares. Null when there are none. */
export function orderedSidingSquares(lines: ReadonlyArray<{ trade: string; qty: string | null; label?: string | null }>): number | null {
  let total = 0
  let found = false
  for (const l of lines) {
    if (String(l.trade).toLowerCase() !== 'siding') continue
    const label = String(l.label ?? '')
    if (!SIDING_PRODUCT.test(label) || NOT_SIDING_PRODUCT.test(label)) continue
    const m = SQUARES_QTY.exec(l.qty ?? '')
    if (!m) continue
    total += Number(m[1])
    found = true
  }
  return found ? r1(total) : null
}

/** Siding-trade lines that did NOT count (housewrap, trim, not in squares, unknown product): logged so a mismatch is visible. */
export function skippedSidingLines(lines: ReadonlyArray<{ trade: string; qty: string | null; label?: string | null }>): string[] {
  return lines
    .filter((l) => String(l.trade).toLowerCase() === 'siding')
    .filter((l) => orderedSidingSquares([l]) === null)
    .map((l) => `${String(l.label ?? '').slice(0, 60)} [${String(l.qty ?? '').slice(0, 30)}]`)
}

/** Drops one PO's entry (the order was cancelled). No entries left = no line. */
export function removePoFromReference(prev: SidingReference | null, poLabel: string | null): SidingReference | null {
  if (!prev) return null
  const pos = { ...prev.pos }
  delete pos[poLabel ? poKey(poLabel) || 'PO' : 'PO']
  if (Object.keys(pos).length === 0) return null
  return { ...prev, pos, orderedSq: r1(Object.values(pos).reduce((a, b) => a + b, 0)) }
}

export function formatReferenceLine(ref: SidingReference): string {
  const pos = Object.entries(ref.pos).map(([k, v]) => `${k}=${r1(v)}`).join(', ')
  return `${REFERENCE_PREFIX} Measured ${r1(ref.measuredSq)} sq · Ordered ${r1(ref.orderedSq)} sq${pos ? ` · POs ${pos}` : ''}${ref.date ? ` · ${ref.date}` : ''}`
}

export function parseReference(notes: string | null | undefined): SidingReference | null {
  const m = LINE_RE.exec(notes ?? '')
  if (!m) return null
  const pos: Record<string, number> = {}
  for (const part of (m[3] ?? '').split(',')) {
    const [k, v] = part.trim().split('=')
    if (k && Number.isFinite(Number(v))) pos[k] = Number(v)
  }
  return { measuredSq: Number(m[1]), orderedSq: Number(m[2]), pos, date: m[4] || null }
}

export function stripReference(notes: string | null | undefined): string {
  return (notes ?? '').split('\n').filter((l) => !l.startsWith(REFERENCE_PREFIX)).join('\n').replace(/\n+$/, '')
}

/** The notes with exactly one reference line (replacing any old one). */
export function withReference(notes: string | null | undefined, ref: SidingReference): string {
  const rest = stripReference(notes)
  return [rest, formatReferenceLine(ref)].filter(Boolean).join('\n')
}

/** Adds one PO's squares to what is already recorded (same PO replaces its own entry), recomputing the total. */
export function addPoToReference(prev: SidingReference | null, args: { measuredSq: number; poLabel: string | null; orderedSq: number; date: string | null }): SidingReference {
  const pos = { ...(prev?.pos ?? {}) }
  pos[args.poLabel ? poKey(args.poLabel) || 'PO' : 'PO'] = args.orderedSq
  const orderedSq = Object.values(pos).reduce((a, b) => a + b, 0)
  return { measuredSq: args.measuredSq, orderedSq: r1(orderedSq), pos, date: args.date }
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
  args: { orgId: string; jobId: string; opportunityId?: string | null; lines: ReadonlyArray<{ trade: string; qty: string | null; label?: string | null }>; poLabel: string | null; today: string; cancelled?: boolean }
): Promise<boolean> {
  try {
    const ordered = args.cancelled ? 0 : orderedSidingSquares(args.lines)
    if (ordered === null) {
      const skipped = skippedSidingLines(args.lines)
      if (skipped.length > 0) console.warn('[siding-reference] siding lines not counted as squares:', skipped.join('; '))
      return false
    }
    if (!args.cancelled) {
      const skipped = skippedSidingLines(args.lines)
      if (skipped.length > 0) console.warn('[siding-reference] siding lines not counted as squares:', skipped.join('; '))
    }
    // The report belongs to the job when linked, otherwise to the job's opportunity.
    type RRow = { id: string; notes: string | null; waste_percent: number; updated_at: string | null }
    let report = null as RRow | null
    const byJob = await admin.from('job_measure_reports').select('id, notes, waste_percent, updated_at').eq('org_id', args.orgId).eq('job_id', args.jobId).maybeSingle()
    report = (byJob.data as RRow | null) ?? null
    if (!report && args.opportunityId) {
      const byOpp = await admin.from('job_measure_reports').select('id, notes, waste_percent, updated_at').eq('org_id', args.orgId).eq('opportunity_id', args.opportunityId).maybeSingle()
      report = (byOpp.data as RRow | null) ?? null
    }
    if (!report) return false
    const { data: walls } = await admin.from('job_measure_elevations').select('*').eq('org_id', args.orgId).eq('report_id', report.id)
    const { data: openings } = await admin.from('job_measure_openings').select('*').eq('org_id', args.orgId).eq('report_id', report.id)
    if (!walls || walls.length === 0) return false
    const byWall = new Map<string, Array<Record<string, unknown>>>()
    for (const o of (openings ?? []) as Array<Record<string, unknown>>) byWall.set(String(o.elevation_id), [...(byWall.get(String(o.elevation_id)) ?? []), o])
    const totals = calculateExteriorMeasureTotals(
      (walls as Array<Record<string, unknown>>).map((w) => ({
        ...(w as object),
        waste_percent: w.waste_percent == null ? Number(report!.waste_percent) : Number(w.waste_percent),
        openings: byWall.get(String(w.id)) ?? [],
      }))
    )
    if (!(totals.siding_squares > 0)) return false
    // Compare-and-set on the version read (a web save in between changes updated_at): re-read once and try again.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const cur = attempt === 0 ? report : ((await admin.from('job_measure_reports').select('id, notes, waste_percent, updated_at').eq('id', report.id).eq('org_id', args.orgId).maybeSingle()).data as RRow | null)
      if (!cur) return false
      const prevRef = parseReference(cur.notes)
      const ref = args.cancelled
        ? removePoFromReference(prevRef, args.poLabel)
        : addPoToReference(prevRef, { measuredSq: totals.siding_squares, poLabel: args.poLabel, orderedSq: ordered, date: args.today })
      let q = admin.from('job_measure_reports').update({ notes: ref ? withReference(cur.notes, ref) : stripReference(cur.notes) }).eq('id', cur.id).eq('org_id', args.orgId)
      q = cur.updated_at ? q.eq('updated_at', cur.updated_at) : q.is('updated_at', null)
      const { data, error } = await q.select('id')
      if (!error && data && data.length > 0) return true
    }
    return false
  } catch {
    return false
  }
}
