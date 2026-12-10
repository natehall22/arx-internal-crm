/**
 * Make customer booking links for a list of checkups (for an email batch). Each link goes through the ONE issuer,
 * `issueCheckupBookingLink` (lib/checkup-self-booking.ts). A checkup that already has a working link is SKIPPED (the link
 * already sent keeps working) unless --rotate is given, which replaces it (the old link stops working).
 *
 * Usage:
 *   npx tsx --env-file=.env.local scripts/issue-checkup-booking-links.ts --org <org id> <checkup id> [<checkup id> ...]
 *   npx tsx --env-file=.env.local scripts/issue-checkup-booking-links.ts --org <org id> --file ids.txt   (one id per line)
 *   add --rotate to replace links that still work
 *
 * Prints CSV to stdout: checkup_id,customer_name,customer_email,address,url (or an error column for ones it skipped).
 * Every read is scoped to the --org company; an id from another company is "Checkup not found".
 */
import { readFileSync } from 'node:fs'

import { issueCheckupBookingLink } from '../lib/checkup-self-booking'
import { orgDb } from '../lib/supabase/org-db'
import { createServiceClient } from '../lib/supabase/service'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function args(argv: string[]): { orgId: string; ids: string[]; rotate: boolean } {
  let orgId = ''
  let rotate = false
  const ids: string[] = []
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--rotate') rotate = true
    else if (argv[i] === '--org') orgId = argv[++i] ?? ''
    else if (argv[i] === '--file') ids.push(...readFileSync(argv[++i] ?? '', 'utf8').split(/\s+/))
    else ids.push(argv[i])
  }
  return { orgId, rotate, ids: Array.from(new Set(ids.map((x) => x.trim()).filter(Boolean))) }
}

const csv = (v: string | null | undefined) => `"${String(v ?? '').replace(/"/g, '""')}"`

async function main() {
  const { orgId, ids, rotate } = args(process.argv.slice(2))
  if (!UUID_RE.test(orgId) || ids.length === 0) {
    console.error('Usage: --org <org id> <checkup id> ... | --file ids.txt')
    process.exit(1)
  }
  const admin = createServiceClient()
  const db = orgDb(admin, orgId)
  console.log('checkup_id,customer_name,customer_email,address,url,error')
  let made = 0
  for (const id of ids) {
    if (!UUID_RE.test(id)) {
      console.log([csv(id), '', '', '', '', csv('Not a checkup id')].join(','))
      continue
    }
    const res = await issueCheckupBookingLink(admin, orgId, id, null, { rotate })
    const { data: ck } = await db.from('job_checkups').select('customer_id, production_job_id').eq('id', id).maybeSingle()
    const c = ck as { customer_id: string | null; production_job_id: string } | null
    const [{ data: cust }, { data: job }] = await Promise.all([
      c?.customer_id ? db.from('customers').select('name, email').eq('id', c.customer_id).maybeSingle() : Promise.resolve({ data: null }),
      c ? db.from('production_jobs').select('address_text').eq('id', c.production_job_id).maybeSingle() : Promise.resolve({ data: null }),
    ])
    const cu = cust as { name: string | null; email: string | null } | null
    const address = (job as { address_text: string | null } | null)?.address_text ?? null
    if (res.ok) made++
    console.log([csv(id), csv(cu?.name), csv(cu?.email), csv(address), res.ok ? csv(res.url) : '', res.ok ? '' : csv('code' in res && res.code === 'live_link' ? `Skipped: a working link was made ${res.createdAt} (use --rotate to replace it)` : res.error)].join(','))
  }
  console.error(`${made} of ${ids.length} links made.`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
