/**
 * Score the in-house lidar roof measure, old (v1) against new (v2) and v2 + outline straightening (v2s,
 * ROOF_MEASURE_STRAIGHTEN_OUTLINES) on the same points.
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
import { buildOffGridScenes, buildScenes } from './lidar-eval-scenes'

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
type Case = { tier: string; name: string; points: LocalPoint[]; truth: Truth; note?: string }
const SQFT = 10.7639
type Variant = 'v1' | 'v2' | 'v2s'
const VARIANTS: Variant[] = ['v1', 'v2', 'v2s']
const PAGE_MIN_SQFT: Record<Variant, number> = { v1: 40, v2: 15, v2s: 15 }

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

async function dbCases(): Promise<Case[]> {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY || !process.env.NEXT_PUBLIC_SUPABASE_URL) {
    console.log('[--db] no service key in the environment: skipping carrier fixtures and instant_estimate_checks (offline scenes only)\n')
    return []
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
    if (l.status === 'ok') out.push({ tier: 'carrier', name: f.name, points: l.points, truth: f })
  }
  // Truth rows that came from a lidar review grade lidar against itself: leave them out, and so are
  // checks marked untrusted ('untrusted:<old source>', see supabase/data-fixes/2026-12-02_untrust_bad_roof_truths.sql).
  // One case per address, using the BEST truth at that address (most facets, then the largest total) rather
  // than the newest: a deal can hold several measures and a partial one (a porch, one wing) is often the
  // newest. Facets come from the measurement the check points at ("measurement <id>" in notes).
  const { data } = await db
    .from('instant_estimate_checks')
    .select('address,lat,lng,truth_source,truth_base_squares,notes,created_at')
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
    if (l.status === 'ok') out.push({ tier: `ie-checks (${row.truth_source})`, name: String(row.address).slice(0, 28), points: l.points, truth: { squares: Number(row.truth_base_squares) } })
  }
  return out
}

async function main() {
  const cases: Case[] = [
    ...buildScenes().map((s) => ({ tier: 'synthetic', name: s.name, points: s.points, truth: { squares: s.trueSquares, pitchRise: s.truePitchRise }, note: s.note })),
    // off the 0.5 m grid and turned: shows the edge-cell over-read, with analytic cap (ridge + hip) truth
    ...buildOffGridScenes().map((s) => ({ tier: 'offgrid', name: s.name, points: s.points, truth: { squares: s.trueSquares, pitchRise: s.truePitchRise, cap: s.trueCapM != null ? s.trueCapM * 3.28084 : undefined }, note: s.note })),
  ]
  if (process.argv.includes('--db')) cases.push(...(await dbCases()))
  const rows: Record<Variant, { c: Case; s: Row }[]> = { v1: [], v2: [], v2s: [] }
  console.log(`${'case'.padEnd(30)} variant  sq-err  page-err  pitch-steps  cap-err  sections`)
  for (const c of cases) {
    for (const v of VARIANTS) {
      const r = measureRoofFromLidar(c.points, { v2: v !== 'v1', straighten: v === 'v2s' })
      if (!r) { console.log(`${c.name.padEnd(30)} ${v}  no building`); continue }
      const s = score(r, c, v)
      rows[v].push({ c, s })
      console.log(`${`${c.tier}/${c.name}`.padEnd(30).slice(0, 30)} ${v}  ${pct(s.squares)}  ${pct(s.page)}   ${String(s.pitchSteps ?? 'n/a').padStart(6)}      ${pct(s.cap)}   ${s.sections}${c.note ? `   [${c.note}]` : ''}`)
    }
  }
  console.log('\nsummary (mean abs error; within 2% / 5% of truth)')
  for (const tier of Array.from(new Set(cases.map((c) => c.tier.split(' ')[0])))) {
    for (const v of VARIANTS) {
      const sel = rows[v].filter((x) => x.c.tier.startsWith(tier)).map((x) => x.s)
      if (!sel.length) continue
      const f = (n: number | null) => (n == null ? 'n/a' : `${(n * 100).toFixed(1)}%`)
      console.log(`${tier.padEnd(10)} ${v}  squares ${f(mean(sel.map((x) => x.squares)))}  page ${f(mean(sel.map((x) => x.page)))}  cap ${f(mean(sel.map((x) => x.cap)))}  ` +
        `pitch-steps ${mean(sel.map((x) => x.pitchSteps))?.toFixed(2) ?? 'n/a'}  within2 ${within(sel.map((x) => x.page), 0.02)}  within5 ${within(sel.map((x) => x.page), 0.05)}  (n=${sel.length})`)
    }
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1 })
