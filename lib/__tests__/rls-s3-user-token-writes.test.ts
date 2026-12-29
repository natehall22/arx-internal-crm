/** @jest-environment node */
/**
 * Security batch S3 (migration 202612220237): pay credit, money, payroll, customers, price books, referrals, notifications and lead
 * sources are written ONLY by server routes with the service client. Their member write policies are gone, so a write through a
 * user-token client (the browser client, lib/supabase/server's cookie client, createRequestScopedClient, or supabase-js createClient
 * with the anon key) either fails in production or, if someone re-adds a policy for it, re-opens the direct-API hole.
 *
 * This guard reads every app source file, finds the variables bound to a user-token client (and aliases of them), and fails on any
 * insert / update / upsert / delete of a locked table through one. Move the write into a route with createServiceClient() instead.
 */
import fs from 'fs'
import path from 'path'

const ROOT = path.resolve(__dirname, '../..')
const DIRS = ['app', 'lib', 'components', 'hooks']

const LOCKED_TABLES = [
  'leads', 'scheduled_appointments', 'projects', 'close_appointments', 'inspection_results',
  'payroll_bonus_lines', 'commissions', 'production_jobs',
  'customers', 'pricebooks', 'pricebook_items',
  'regions', 'teams', 'dashboard_settings', 'appointment_types', 'adder_categories', 'custom_reports', 'inspection_status_updates',
  'referrals', 'notifications', 'lead_sources',
  // Migration 202612290500: job and customer files.
  'documents', 'photos', 'cost_attachments',
]
/** Not even read with the user token (their SELECT policy goes too, 202612290500). */
const READ_LOCKED_TABLES = ['documents']

/** file -> "table op" writes that are allowed through the user token, each with its reason. Keep this list short. */
const ALLOWED: Record<string, { writes: string[]; why: string }> = {
  'app/api/notifications/route.ts': { writes: ['notifications update'], why: 'a person marks their OWN notifications read (policy notifications_recipient_update)' },
  'app/api/canvass/import/route.ts': { writes: ['leads insert'], why: 'CSV import of a rep\'s own pins; leads INSERT policy kept (owner_user_id = the importer). Open item.' },
}

const USER_FACTORIES = /\b(createClientBrowser|getClientBrowser|createServerClient|createRequestScopedClient|createBrowserClient)\s*\(/

function walk(dir: string, out: string[]) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name === '__tests__' || e.name === 'node_modules' || e.name === 'test-helpers') continue
      walk(p, out)
    } else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p)
  }
}

/** Names bound to a user-token client in this source, plus the inline factory calls. */
function userClientNames(src: string): Set<string> {
  const names = new Set<string>()
  const fromServerOrBrowser = /from '@\/lib\/supabase\/(server|client)'/.test(src)
  const anonJs = /from '@supabase\/supabase-js'/.test(src) && /NEXT_PUBLIC_SUPABASE_ANON_KEY/.test(src)
  const bind = /(?:const|let|var)\s+(\w+)\s*(?::[^=]+)?=\s*(?:await\s+)?(\w+)\s*\(/g
  let m: RegExpExecArray | null
  while ((m = bind.exec(src))) {
    const [, name, fn] = m
    if (USER_FACTORIES.test(`${fn}(`)) names.add(name)
    else if (fn === 'createClient' && (fromServerOrBrowser || anonJs)) names.add(name)
  }
  // `{ client: authClient } = getAuthClient(...)` style helpers that wrap an anon-key client
  if (anonJs) {
    const destr = /\{\s*client\s*:\s*(\w+)/g
    while ((m = destr.exec(src))) names.add(m[1])
  }
  // aliases: const supabase = authClient
  let grew = true
  while (grew) {
    grew = false
    const alias = /(?:const|let|var)\s+(\w+)\s*=\s*(\w+)\s*(?:;|\n)/g
    while ((m = alias.exec(src))) if (names.has(m[2]) && !names.has(m[1])) { names.add(m[1]); grew = true }
  }
  return names
}

/** "table op" for every write to a locked table through a user-token client (named or inline). */
function userTokenWrites(src: string): string[] {
  const names = userClientNames(src)
  const receivers = [...Array.from(names).map((n) => `\\b${n}`), '\\b(?:createClientBrowser|getClientBrowser|createServerClient|createClient)\\(\\)']
  if (receivers.length === 0) return []
  const out: string[] = []
  const re = new RegExp(`(?:${receivers.join('|')})\\s*\\.from\\(\\s*['"\`](${LOCKED_TABLES.join('|')})['"\`]\\s*\\)`, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    const rest = src.slice(re.lastIndex)
    const stop = rest.search(/\.from\(|;\s*\n/)
    const chain = stop === -1 ? rest : rest.slice(0, stop)
    const op = chain.match(/\.(insert|update|upsert|delete)\(/) ?? (READ_LOCKED_TABLES.includes(m[1]) ? chain.match(/\.(select)\(/) : null)
    if (op) out.push(`${m[1]} ${op[1]}`)
  }
  return out
}

describe('S3: locked tables are never written through a user-token client', () => {
  const files: string[] = []
  for (const d of DIRS) walk(path.join(ROOT, d), files)

  test('the scanner sees the patterns it guards (not vacuous)', () => {
    expect(userTokenWrites(`import { createClientBrowser } from '@/lib/supabase/client'\nconst supabase = createClientBrowser()\nawait supabase\n  .from('production_jobs')\n  .update({ a: 1 })\n  .eq('id', x)\n`)).toEqual(['production_jobs update'])
    expect(userTokenWrites(`import { createServerClient } from '@/lib/supabase/server'\nconst authClient = createServerClient()\nconst supabase = authClient\nawait supabase.from('notifications').insert({})\n`)).toEqual(['notifications insert'])
    expect(userTokenWrites(`import { createClient } from '@/lib/supabase/server'\nawait createClient().from('lead_sources').update(p).eq('id', 1)\n`)).toEqual(['lead_sources update'])
    expect(userTokenWrites(`import { createClient } from '@supabase/supabase-js'\nconst k = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY\nconst { client: authClient } = getAuthClient(req)\nawait authClient.from('leads').delete().eq('id', 1)\n`)).toEqual(['leads delete'])
    // the service client is fine
    expect(userTokenWrites(`import { createServiceClient } from '@/lib/supabase/service'\nconst admin = createServiceClient()\nawait admin.from('leads').update({}).eq('id', 1)\n`)).toEqual([])
    expect(userTokenWrites(`import { createClient } from '@/lib/supabase/server'\nconst supabase = createClient()\nawait supabase.from('documents').select('id')\n`)).toEqual(['documents select'])
    // a read of any other table through the user token is fine
    expect(userTokenWrites(`import { createClient } from '@/lib/supabase/server'\nconst supabase = createClient()\nawait supabase.from('customers').select('id')\n`)).toEqual([])
  })

  test('no app file writes a locked table with the user token (except the listed, explained ones)', () => {
    const found: string[] = []
    for (const f of files) {
      const rel = path.relative(ROOT, f).split(path.sep).join('/')
      if (rel.startsWith('lib/supabase/')) continue
      const writes = userTokenWrites(fs.readFileSync(f, 'utf8'))
      const allowed = ALLOWED[rel]?.writes ?? []
      for (const w of writes) if (!allowed.includes(w)) found.push(`${rel}: ${w}`)
    }
    expect(found).toEqual([])
  })

  test('no file that builds a user-token client names the file tables at all (a client handed on under another name included)', () => {
    // The job page builds both clients; its one read of `documents` is on the service client (`admin`). Any other shape is looked at again.
    const SERVICE_READ = "orgDb(admin, profile.org_id).from('documents')"
    const named = files.filter((f) => {
      let src = fs.readFileSync(f, 'utf8')
      if (path.relative(ROOT, f) === 'app/ops/jobs/[id]/JobView.tsx') {
        expect(src).toContain('const admin = createServiceClient()')
        src = src.split(SERVICE_READ).join('')
      }
      return userClientNames(src).size > 0 && /\.from\(\s*['"`](documents|photos|cost_attachments)['"`]/.test(src)
    })
    expect(named.map((f) => path.relative(ROOT, f))).toEqual([])
  })

  test('the iPhone app reads no file table directly', () => {
    const swift: string[] = []
    const look = (dir: string) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) look(p); else if (p.endsWith('.swift')) swift.push(p) } }
    look(path.join(ROOT, 'ARX Sales'))
    expect(swift.length).toBeGreaterThan(10)
    expect(swift.filter((f) => /\.from\(\s*"(documents|photos|cost_attachments)"/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f))).toEqual([])
  })

  test('every allowance is still needed (delete it once the write is gone)', () => {
    for (const [rel, a] of Object.entries(ALLOWED)) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      const writes = userTokenWrites(src)
      for (const w of a.writes) expect({ rel, w, present: writes.includes(w) }).toEqual({ rel, w, present: true })
    }
  })
})
