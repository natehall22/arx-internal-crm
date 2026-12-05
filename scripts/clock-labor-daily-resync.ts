/**
 * Re-date time-clock job labor lines written before the daily change (one line per job and pay week, dated the week ending)
 * by re-costing their weeks with the ONE writer (syncTimeFeeds). Payroll hours are not touched.
 *
 * Reversible: take the release_backups snapshot first and record it after (see supabase/migrations/202612050110_visit_labor_costs.sql):
 *   1. SELECT * FROM release_backups.clock_labor_daily('<org>', 'snapshot');           -- note the run_id
 *   2. npx tsx scripts/clock-labor-daily-resync.ts --org <org> --apply
 *   3. SELECT * FROM release_backups.clock_labor_daily('<org>', 'record', '<run_id>');
 *   Undo: SELECT * FROM release_backups.undo_clock_labor_daily('<run_id>');
 * Without --apply it only lists the weeks and jobs it would re-cost.
 */
import { createClient } from '@supabase/supabase-js'

import { resyncPreDailyClockLines } from '@/lib/time-tracking-db'

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function main() {
  const orgId = arg('org')
  if (!orgId) throw new Error('Pass --org <org id>')
  const apply = process.argv.includes('--apply')
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } })
  const res = await resyncPreDailyClockLines(admin, orgId, { apply })
  for (const w of res.weeks) console.log(`week ending ${w.weekEnding}: ${w.jobIds.length} job(s)`)
  console.log(apply ? `Re-costed ${res.weeks.length} week(s); ${res.costLines} line(s) changed.` : `Preview only: ${res.weeks.length} week(s). Re-run with --apply.`)
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
