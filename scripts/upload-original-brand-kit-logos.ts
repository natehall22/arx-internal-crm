/**
 * One-time step before the original company's brand-kit seed (supabase/data-fixes/2026-12-07_brand_kit_original_company.sql):
 * copy the two bundled logos, byte for byte, into that company's own folder of the `files` bucket, so its printed documents keep
 * exactly the artwork they print today once they read the logo from its kit.
 *
 *   npx tsx scripts/upload-original-brand-kit-logos.ts <org id>            dry run: says what it would upload
 *   npx tsx scripts/upload-original-brand-kit-logos.ts <org id> --write    uploads (never overwrites; an existing object is md5-checked)
 *
 * Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (exported or in .env.local). Refuses a company not flagged
 * original_brand: this artwork is that company's and must never be put in another company's folder.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { ORIGINAL_DOCUMENT_LOGO_FILE, ORIGINAL_LOGO_MD5, ORIGINAL_REPORT_LOGO_FILE } from '../lib/brand-kit-original'

function loadEnvLocal() {
  try {
    for (const line of readFileSync(resolve(process.cwd(), '.env.local'), 'utf8').split('\n')) {
      const t = line.trim()
      const eq = t.indexOf('=')
      if (!t || t.startsWith('#') || eq <= 0) continue
      const key = t.slice(0, eq).trim()
      const value = t.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, '$2')
      if (!(key in process.env)) process.env[key] = value
    }
  } catch {
    // .env.local is optional when the env is exported
  }
}

const md5 = (b: Buffer) => createHash('md5').update(b).digest('hex')

async function main() {
  loadEnvLocal()
  const [orgId, flag] = process.argv.slice(2)
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orgId ?? '')) throw new Error('usage: <org id> [--write]')
  const write = flag === '--write'
  const { createServiceClient } = await import('../lib/supabase/service')
  const admin = createServiceClient()

  const { data: org, error } = await admin.from('orgs').select('id, original_brand').eq('id', orgId).maybeSingle()
  if (error) throw error
  if (!org) throw new Error('company not found')
  if (org.original_brand !== true) throw new Error('this company is not the original company (orgs.original_brand); refusing')

  const files = [
    { from: ORIGINAL_DOCUMENT_LOGO_FILE, to: `org/${orgId}/logo-document.png`, md5: ORIGINAL_LOGO_MD5.document },
    { from: ORIGINAL_REPORT_LOGO_FILE, to: `org/${orgId}/logo-report.png`, md5: ORIGINAL_LOGO_MD5.report },
  ]
  for (const f of files) {
    const bytes = readFileSync(resolve(process.cwd(), 'public', f.from.replace(/^\//, '')))
    if (md5(bytes) !== f.md5) throw new Error(`${f.from} is not the expected file (md5 ${md5(bytes)})`)
    const existing = await admin.storage.from('files').download(f.to)
    if (existing.data) {
      const have = md5(Buffer.from(await existing.data.arrayBuffer()))
      console.log(`${f.to}: already there, ${have === f.md5 ? 'identical' : `DIFFERENT (md5 ${have}) — not touched`}`)
      continue
    }
    if (!write) {
      console.log(`${f.to}: would upload ${f.from} (${bytes.length} bytes)`)
      continue
    }
    const { error: upErr } = await admin.storage.from('files').upload(f.to, bytes, { contentType: 'image/png', upsert: false })
    if (upErr) throw upErr
    console.log(`${f.to}: uploaded ${bytes.length} bytes`)
  }
  if (!write) console.log('Dry run. Add --write to upload.')
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
