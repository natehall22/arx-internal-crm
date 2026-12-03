/**
 * Score the in-house lidar roof measure, old (v1) against new (v2), v2 + outline straightening (v2s,
 * ROOF_MEASURE_STRAIGHTEN_OUTLINES) and v2 + line typing (v2t, ROOF_MEASURE_LIDAR_LINE_TYPING) on the same points.
 *
 *   npm run lidar:eval                 offline synthetic scenes (no database needed)
 *   npm run lidar:eval -- --db         + carrier fixtures + instant_estimate_checks (read-only; needs
 *                                        the service key in .env.local, ingested tiles)
 *
 * Metrics per variant: totals.squares error (what the Instant Estimate reads), PAGE squares error
 * (outline polygon area x whole-rise multiplier per section, what the rep sees), pitch error in
 * whole-rise steps (predominant section vs truth), ridge+hip cap error, section count.
 * Read-only. Truth: scripts/roof-measure-eval-fixtures.json, docs/measure-tool/lessons-learned.md,
 * Nathan-confirmed hand measures where recorded, and the analytic synthetic scenes.
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { measureRoofFromLidar, type LidarRoofResult, type LocalPoint } from '../lib/lidar/roof-planes'
import { ringArea } from '../lib/lidar/roof-planes-v2'
import { getClosestPitchOption } from '../lib/roof-pitch-options'
import { pitchBand } from '../lib/lidar/pitch-bands'
import { buildLineScenes, buildOffGridScenes, buildScenes } from './lidar-eval-scenes'

for (const filename of ['.env.local', '.env']) {
  const p = resolve(process.cwd(), filename)
  if (!existsSync(p)) continue
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (!m || process.env[m[1]] != null) continue
    process.env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '')
  }
}

type Truth = { squares: number; pitchRise?: number; ridge?: number; hip?: number; cap?: number; valley?: number; eaves?: number }
/** `id` is stable across runs (carrier fixture name, ie-<check id prefix>, scene name) so rows can be named in a report. */
type Case = { tier: string; id: string; name: string; points: LocalPoint[]; truth: Truth; note?: string }
/** An address that has BOTH an in_house_reviewed and an in_house_manual truth (best of each, same rule as the cases). */
type TruthPair = { address: string; reviewed: TruthRow; manual: TruthRow; lat: number; lng: number }
type TruthRow = { id: string; squares: number; facets: number | null; measurementId: string | null; createdAt: string }
const SQFT = 10.7639
/** A reviewed and a manual truth this close are the same house. */
const PAIR_MATCH_M = 15
/** v2s = v2 + outline straightening; v2t = v2 + line typing from how planes meet (lines only, squares identical to v2). */
type Variant = 'v1' | 'v2' | 'v2s' | 'v2t'
const VARIANTS: Variant[] = ['v1', 'v2', 'v2s', 'v2t']
const PAGE_MIN_SQFT: Record<Variant, number> = { v1: 40, v2: 15, v2s: 15, v2t: 15 }
const runVariant = (points: LocalPoint[], v: Variant) =>
  measureRoofFromLidar(points, { v2: v !== 'v1', straighten: v === 'v2s', lineTyping: v === 'v2t', explain: true })

/** What the rep sees: sum over sections of outline polygon area x whole-rise multiplier (v2: low-slope planes wait, not counted). */
function pageSquares(r: LidarRoofResult, v: Variant): number {
  let sq = 0
  for (const p of r.planes) {
    if (p.flatAreaM2 * SQFT < PAGE_MIN_SQFT[v] || p.outline.length < 3) continue
    if (v !== 'v1' && pitchBand(p.pitchDegrees) === 'flat') continue
    sq += (Math.abs(ringArea(p.outline)) * SQFT * (getClosestPitchOption(p.pitchDegrees)?.multiplier ?? 1)) / 100
  }
  return sq
}
function predominantRise(r: LidarRoofResult): number | null {
  const big = r.planes.slice().sort((a, b) => b.flatAreaM2 - a.flatAreaM2)[0]
  return big ? (getClosestPitchOption(big.pitchDegrees)?.rise ?? null) : null
}

type Row = { squares: number; page: number; pitchSteps: number | null; cap: number | null; sections: number }
function score(r: LidarRoofResult, c: Case, v: Variant): Row {
  const t = r.totals
  const capTruth = c.truth.cap ?? (c.truth.ridge != null && c.truth.hip != null ? c.truth.ridge + c.truth.hip : undefined)
  const pr = predominantRise(r)
  return {
    squares: (t.squares - c.truth.squares) / c.truth.squares,
    page: (pageSquares(r, v) - c.truth.squares) / c.truth.squares,
    pitchSteps: c.truth.pitchRise != null && pr != null ? pr - c.truth.pitchRise : null,
    cap: capTruth ? (t.ridgeLf + t.hipLf - capTruth) / capTruth : null,
    sections: r.planes.length,
  }
}

const pct = (x: number | null) => (x == null ? '   n/a' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`.padStart(7))
const mean = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => x != null).map(Math.abs); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null }
const within = (xs: (number | null)[], t: number) => { const v = xs.filter((x): x is number => x != null); return v.length ? `${v.filter((x) => Math.abs(x) <= t).length}/${v.length}` : 'n/a' }

async function dbCases(): Promise<{ cases: Case[]; pairs: TruthPair[] }> {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY || !process.env.NEXT_PUBLIC_SUPABASE_URL) {
    console.log('[--db] no service key in the environment: skipping carrier fixtures and instant_estimate_checks (offline scenes only)\n')
    return { cases: [], pairs: [] }
  }
  const { createClient } = await import('@supabase/supabase-js')
  const { loadBuildingPointsNear } = await import('../lib/lidar/building-points')
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } })
  const out: Case[] = []
  const fixtures = [
    { name: 'corriher', lat: 35.58678368308799, lng: -80.65420313016108, squares: 74.02, ridge: 135.3, hip: 190.69 },
    { name: 'magnolia', lat: 35.4737195, lng: -80.8817724, squares: 27.99, ridge: 105.95, hip: 8.73 },
    { name: 'morales', lat: 35.55368020445127, lng: -80.58993369704308, squares: 12.6, ridge: 55.75, hip: 0 },
    { name: 'randyhart', lat: 35.52030365785559, lng: -80.66534543505763, squares: 17.01, ridge: 0, hip: 81, valley: 27, eaves: 168 },
    { name: 'kison', lat: 35.43764490274893, lng: -80.63291698773156, squares: 17.46, ridge: 64.67, valley: 40.83, eaves: 127.5 },
    { name: 'nottingham', lat: 35.4876174, lng: -80.77528219999999, squares: 37.83, ridge: 123.5, hip: 26.76 },
    { name: 'peduto', lat: 35.32260087009757, lng: -80.61937674425458, squares: 34.6, cap: 100.88, eaves: 163.39 },
    { name: 'kaestner', lat: 35.393335094332826, lng: -80.56620571752828, squares: 23.16, cap: 107.72, eaves: 187.77 },
    { name: 'florence', lat: 35.500182216014956, lng: -80.58880566499609, squares: 12.65, ridge: 45.69, hip: 0 },
    { name: 'denbur', lat: 35.228288748919226, lng: -80.67331340817, squares: 27.53 },
  ]
  for (const f of fixtures) {
    const l = await loadBuildingPointsNear(db, f.lat, f.lng)
    if (l.status === 'ok') out.push({ tier: 'carrier', id: f.name, name: f.name, points: l.points, truth: f })
  }
  // Truth rows that came from a lidar review grade lidar against itself: leave them out, and so are
  // checks marked untrusted ('untrusted:<old source>', see supabase/data-fixes/2026-12-02_untrust_bad_roof_truths.sql).
  // One case per address, using the BEST truth at that address (most facets, then the largest total) rather
  // than the newest: a deal can hold several measures and a partial one (a porch, one wing) is often the
  // newest. Facets come from the measurement the check points at ("measurement <id>" in notes).
  const { data } = await db
    .from('instant_estimate_checks')
    .select('id,address,lat,lng,truth_source,truth_base_squares,notes,created_at')
    .eq('measure_source', 'lidar')
    .not('truth_base_squares', 'is', null)
    .neq('truth_source', 'lidar_reviewed')
    .not('truth_source', 'like', 'untrusted:%')
    .order('created_at', { ascending: false })
    .limit(400)
  const rows = data ?? []
  const measureId = (notes: unknown) => /measurement ([0-9a-f-]{36})/.exec(String(notes ?? ''))?.[1] ?? null
  const ids = Array.from(new Set(rows.map((r) => measureId(r.notes)).filter((x): x is string => !!x)))
  const facets = new Map<string, number>()
  for (let i = 0; i < ids.length; i += 100) {
    const { data: ms } = await db.from('roof_measurements').select('id,facet_count').in('id', ids.slice(i, i + 100))
    for (const m of ms ?? []) facets.set(String(m.id), Number(m.facet_count) || 0)
  }
  const best = new Map<string, (typeof rows)[number]>()
  const rank = (r: (typeof rows)[number]) => [facets.get(measureId(r.notes) ?? '') ?? 0, Number(r.truth_base_squares) || 0] as const
  for (const row of rows) {
    const addr = String(row.address ?? '').trim().toLowerCase()
    if (!addr || row.lat == null || row.lng == null || !(Number(row.truth_base_squares) > 0)) continue
    const cur = best.get(addr)
    const [f, t] = rank(row)
    const [cf, ct] = cur ? rank(cur) : [-1, -1]
    if (!cur || f > cf || (f === cf && t > ct)) best.set(addr, row)
  }
  for (const row of Array.from(best.values())) {
    const l = await loadBuildingPointsNear(db, row.lat, row.lng)
    if (l.status === 'ok') out.push({ tier: `ie-checks (${row.truth_source})`, id: `ie-${String(row.id).slice(0, 8)}`, name: String(row.address), points: l.points, truth: { squares: Number(row.truth_base_squares) } })
  }

  // Reviewed vs manual truth at the same HOUSE: matched by location (within 15 m), not by address text, so "Dr" vs
  // "Drive" still pairs. Best row of each source per address first (same rank as above), then nearest manual per reviewed.
  const bestBy = new Map<string, Map<string, (typeof rows)[number]>>()
  for (const row of rows) {
    const addr = String(row.address ?? '').trim().toLowerCase()
    const src = String(row.truth_source ?? '')
    if (!addr || row.lat == null || row.lng == null || !(Number(row.truth_base_squares) > 0) || (src !== 'in_house_reviewed' && src !== 'in_house_manual')) continue
    const m = bestBy.get(addr) ?? new Map()
    const cur = m.get(src)
    const [f, t] = rank(row)
    const [cf, ct] = cur ? rank(cur) : [-1, -1]
    if (!cur || f > cf || (f === cf && t > ct)) m.set(src, row)
    bestBy.set(addr, m)
  }
  const truthRow = (r: (typeof rows)[number]): TruthRow => {
    const mid = measureId(r.notes)
    return { id: `ie-${String(r.id).slice(0, 8)}`, squares: Number(r.truth_base_squares), facets: mid ? (facets.get(mid) ?? null) : null, measurementId: mid, createdAt: String(r.created_at ?? '').slice(0, 10) }
  }
  const reviewedRows = Array.from(bestBy.values()).map((m) => m.get('in_house_reviewed')).filter((r): r is (typeof rows)[number] => !!r)
  const manualRows = Array.from(bestBy.values()).map((m) => m.get('in_house_manual')).filter((r): r is (typeof rows)[number] => !!r)
  const metres = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) =>
    Math.hypot((a.lat - b.lat) * 111_320, (a.lng - b.lng) * 111_320 * Math.cos((a.lat * Math.PI) / 180))
  const pairs: TruthPair[] = []
  for (const rv of reviewedRows) {
    let bestMn: (typeof rows)[number] | null = null, bestD = Infinity
    for (const mn of manualRows) {
      const d = metres({ lat: Number(rv.lat), lng: Number(rv.lng) }, { lat: Number(mn.lat), lng: Number(mn.lng) })
      if (d < bestD) { bestD = d; bestMn = mn }
    }
    if (!bestMn || bestD > PAIR_MATCH_M) continue
    pairs.push({ address: `${String(rv.address)}${String(bestMn.address).trim().toLowerCase() !== String(rv.address).trim().toLowerCase() ? `  (manual: ${String(bestMn.address)}, ${Math.round(bestD)} m)` : ''}`, reviewed: truthRow(rv), manual: truthRow(bestMn), lat: Number(rv.lat), lng: Number(rv.lng) })
  }
  console.log(`[--db] reviewed vs manual: ${reviewedRows.length} reviewed and ${manualRows.length} manual addresses; ${pairs.length} pairs within ${PAIR_MATCH_M} m`)
  return { cases: out, pairs }
}

/**
 * Plane pairs that share an outline boundary but got NO line in the result. Measured on the outlines (local metres): a
 * point every 0.25 m along each plane's outline that lies within 0.35 m of another plane's outline counts toward that pair.
 * Pieces of one plane (v2 originId) are not folds and are skipped. Lines are only made for ≥ ~2 m of shared cells
 * (roof-planes.ts, samples < 4) and for non-parallel planes, so `short` = dropped as too short, `long` = something else.
 */
function unlinedBoundaries(r: LidarRoofResult): { short: { n: number; m: number }; long: { n: number; m: number } } {
  type P = { x: number; y: number }
  const segDist = (p: P, a: P, b: P) => {
    const dx = b.x - a.x, dy = b.y - a.y
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)))
    return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y)
  }
  const near = (p: P, ring: P[]) => ring.some((a, i) => segDist(p, a, ring[(i + 1) % ring.length]) < 0.35)
  const lined = new Set(r.edges.map((e) => `${Math.min(e.planeA, e.planeB)}|${Math.max(e.planeA, e.planeB)}`))
  const shared = new Map<string, number>()
  r.planes.forEach((pi, i) => {
    const ring = pi.outline
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k], b = ring[(k + 1) % ring.length]
      const len = Math.hypot(b.x - a.x, b.y - a.y)
      for (let t = 0.125; t < len; t += 0.25) {
        const p = { x: a.x + ((b.x - a.x) * t) / len, y: a.y + ((b.y - a.y) * t) / len }
        r.planes.forEach((pj, j) => {
          if (j === i || (pi.originId != null && pi.originId === pj.originId) || !near(p, pj.outline)) return
          const key = `${Math.min(i, j)}|${Math.max(i, j)}`
          shared.set(key, (shared.get(key) ?? 0) + 0.125) // both sides walk the same boundary: half each
        })
      }
    }
  })
  const out = { short: { n: 0, m: 0 }, long: { n: 0, m: 0 } }
  for (const [key, m] of Array.from(shared.entries())) {
    if (lined.has(key) || m < 0.5) continue
    const b = m < 2 ? out.short : out.long
    b.n++
    b.m += m
  }
  return out
}

/** Per-type LF (ft) beside the carrier's own per-type numbers where the report has them; step LF split by why it is step. */
function lfLine(r: LidarRoofResult, c: Case, v: Variant): string {
  const t = r.totals
  const tr = (x: number | undefined) => (x == null ? '' : `/${Math.round(x)}`)
  const capT = c.truth.cap ?? (c.truth.ridge != null && c.truth.hip != null ? c.truth.ridge + c.truth.hip : undefined)
  const u = unlinedBoundaries(r)
  const ft = (m: number) => Math.round(m * 3.28084)
  const whyStep = new Map<string, number>()
  for (const e of r.edges) if (e.type === 'step') whyStep.set(e.why ?? '?', (whyStep.get(e.why ?? '?') ?? 0) + e.lengthM)
  const why = Array.from(whyStep.entries()).sort((a, b) => b[1] - a[1]).map(([k, m]) => `${k} ${ft(m)}`).join(', ')
  return `   ${c.id.padEnd(12).slice(0, 12)} ${v.padEnd(3)}  ridge ${t.ridgeLf}${tr(c.truth.ridge)}  hip ${t.hipLf}${tr(c.truth.hip)}  cap ${t.ridgeLf + t.hipLf}${tr(capT)}  ` +
    `valley ${t.valleyLf}${tr(c.truth.valley)}  step ${t.stepLf}${why ? ` (${why})` : ''}  unknown ${t.unknownLf}  eave ${t.eaveLf}${tr(c.truth.eaves)}  ` +
    `| no line: <2 m ${u.short.n} (${ft(u.short.m)} ft)  >=2 m ${u.long.n} (${ft(u.long.m)} ft)`
}

/**
 * Per face (v2): its pitch, drain bearing, eave and rake (as the totals count them) and its OUTER edge — the part of its
 * outline that touches no other face (0.35 m) — so a short eave total can be traced to faces whose outer edge is not
 * counted as eave or rake (an uphill outer side is skipped; an edge onto a lower roof is not outer).
 */
function faceLines(r: LidarRoofResult): string {
  type P = { x: number; y: number }
  const segDist = (p: P, a: P, b: P) => {
    const dx = b.x - a.x, dy = b.y - a.y
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)))
    return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y)
  }
  const ft = (m: number) => Math.round(m * 3.28084)
  let eave = 0, rake = 0, outer = 0
  const parts = r.planes.map((pl, i) => {
    let o = 0
    const ring = pl.outline
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k], b = ring[(k + 1) % ring.length]
      const len = Math.hypot(b.x - a.x, b.y - a.y)
      for (let t = 0.125; t < len; t += 0.25) {
        const p = { x: a.x + ((b.x - a.x) * t) / len, y: a.y + ((b.y - a.y) * t) / len }
        const touches = r.planes.some((q, j) => j !== i && q.outline.some((qa, m) => segDist(p, qa, q.outline[(m + 1) % q.outline.length]) < 0.35))
        if (!touches) o += 0.25
      }
    }
    eave += pl.eaveM; rake += pl.rakeM; outer += o
    return `f${pl.id} ${pl.pitchDegrees.toFixed(0)}° ${Math.round(pl.drainAzimuthDegrees)}° e${ft(pl.eaveM)} r${ft(pl.rakeM)} o${ft(o)}`
  })
  return `eave ${ft(eave)} + rake ${ft(rake)} vs outer edge ${ft(outer)} (plan)  | ${parts.join('; ')}`
}

async function main() {
  const cases: Case[] = [
    ...buildScenes().map((s) => ({ tier: 'synthetic', id: s.name, name: s.name, points: s.points, truth: { squares: s.trueSquares, pitchRise: s.truePitchRise }, note: s.note })),
    // off the 0.5 m grid and turned: shows the edge-cell over-read, with analytic cap (ridge + hip) truth
    ...buildOffGridScenes().map((s) => ({ tier: 'offgrid', id: s.name.replace('off-grid ', 'og-'), name: s.name, points: s.points, truth: { squares: s.trueSquares, pitchRise: s.truePitchRise, cap: s.trueCapM != null ? s.trueCapM * 3.28084 : undefined }, note: s.note })),
  ]
  let pairs: TruthPair[] = []
  if (process.argv.includes('--db')) {
    const db = await dbCases()
    cases.push(...db.cases)
    pairs = db.pairs
  }
  const rows: Record<Variant, { c: Case; s: Row }[]> = { v1: [], v2: [], v2s: [], v2t: [] }
  const lfLines: string[] = []
  const faceRows: string[] = []
  console.log(`${'tier'.padEnd(20)} ${'row id'.padEnd(12)} variant  sq-err  page-err  pitch-steps  cap-err  sections  address / scene`)
  for (const c of cases) {
    for (const v of VARIANTS) {
      const r = runVariant(c.points, v)
      if (!r) { console.log(`${c.tier.padEnd(20).slice(0, 20)} ${c.id.padEnd(12).slice(0, 12)} ${v}  no building   ${c.name}`); continue }
      const s = score(r, c, v)
      rows[v].push({ c, s })
      console.log(`${c.tier.padEnd(20).slice(0, 20)} ${c.id.padEnd(12).slice(0, 12)} ${v.padEnd(3)}  ${pct(s.squares)}  ${pct(s.page)}   ${String(s.pitchSteps ?? 'n/a').padStart(6)}      ${pct(s.cap)}   ${String(s.sections).padStart(3)}   ${c.name}${c.note ? `   [${c.note}]` : ''}`)
      if (c.tier === 'carrier' || c.tier === 'offgrid') lfLines.push(lfLine(r, c, v))
      if (c.tier === 'carrier' && v === 'v2') faceRows.push(`   ${c.id.padEnd(12)} ${c.truth.eaves != null ? `(carrier eave ${Math.round(c.truth.eaves)})  ` : ''}${faceLines(r)}`)
    }
  }
  // line-typing scenes: per-type LF against their analytic truth (lines only — squares are scored above)
  for (const sc of buildLineScenes()) {
    const M = 3.28084
    const lt = sc.trueLines
    const c: Case = { tier: 'lines', id: sc.name.slice(7, 19), name: sc.name, points: sc.points, truth: { squares: sc.trueSquares || 1, ridge: lt.ridge * M, hip: lt.hip * M, valley: lt.valley * M } }
    for (const v of VARIANTS) {
      const r = runVariant(sc.points, v)
      if (r) lfLines.push(`${lfLine(r, c, v)}   [truth step ${Math.round(lt.step * M)}]`)
    }
  }
  if (lfLines.length) {
    console.log('\nlines by type, ft (lidar/truth where the report has it); step split by why it is step; "no line" = plane pairs sharing a boundary with no line')
    for (const l of lfLines) console.log(l)
  }
  if (faceRows.length) {
    console.log('\nfaces (v2): per face pitch, drain bearing, eave e / rake r as counted, outer edge o = outline not touching another face (ft)')
    for (const l of faceRows) console.log(l)
  }
  if (pairs.length) {
    console.log(`\nsame house, both truths (best in_house_reviewed vs nearest best in_house_manual within ${PAIR_MATCH_M} m; v2 page squares there)`)
    const { loadBuildingPointsNear } = await import('../lib/lidar/building-points')
    const { createClient } = await import('@supabase/supabase-js')
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } })
    const diffs: number[] = []
    for (const p of pairs) {
      const d = (p.reviewed.squares - p.manual.squares) / p.manual.squares
      diffs.push(d)
      const l = await loadBuildingPointsNear(db, p.lat, p.lng)
      const r = l.status === 'ok' ? runVariant(l.points, 'v2') : null
      const page = r ? pageSquares(r, 'v2') : null
      const fac = (x: number | null) => (x == null ? '?' : String(x))
      console.log(`  reviewed ${p.reviewed.id} ${p.reviewed.squares.toFixed(2)} sq (${fac(p.reviewed.facets)} facets, ${p.reviewed.createdAt})  ` +
        `manual ${p.manual.id} ${p.manual.squares.toFixed(2)} sq (${fac(p.manual.facets)} facets, ${p.manual.createdAt})  ` +
        `reviewed vs manual ${pct(d)}  v2 page ${page == null ? 'n/a' : page.toFixed(2)}   ${p.address}`)
    }
    const med = (xs: number[]) => { const v = xs.slice().sort((a, b) => a - b); return v[Math.floor(v.length / 2)] }
    console.log(`  ${pairs.length} addresses; reviewed vs manual median ${pct(med(diffs))}, mean abs ${pct(mean(diffs))}`)
  }
  console.log('\nsummary (mean abs error; page median signed = over (+) / under (-) bias; within 2% / 5% of truth)')
  for (const tier of Array.from(new Set(cases.map((c) => c.tier)))) {
    for (const v of VARIANTS) {
      const sel = rows[v].filter((x) => x.c.tier === tier).map((x) => x.s)
      if (!sel.length) continue
      const f = (n: number | null) => (n == null ? 'n/a' : `${(n * 100).toFixed(1)}%`)
      console.log(`${tier.padEnd(30)} ${v.padEnd(3)}  squares ${f(mean(sel.map((x) => x.squares)))}  page ${f(mean(sel.map((x) => x.page)))}  cap ${f(mean(sel.map((x) => x.cap)))}  ` +
        `page median (signed) ${f(sel.map((x) => x.page).sort((a, b) => a - b)[Math.floor(sel.length / 2)])}  pitch-steps ${mean(sel.map((x) => x.pitchSteps))?.toFixed(2) ?? 'n/a'}  within2 ${within(sel.map((x) => x.page), 0.02)}  within5 ${within(sel.map((x) => x.page), 0.05)}  (n=${sel.length})`)
    }
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1 })
