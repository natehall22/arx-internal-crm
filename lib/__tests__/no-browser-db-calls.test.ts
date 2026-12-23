/** @jest-environment node */
/**
 * H1 (edge audit 2026-12-23): the browser never holds the sign-in session (httpOnly cookie; no token to page JavaScript), so
 * any database call from page code runs as anonymous and fails. A dozen screens were silently broken that way. This guard
 * fails on any new one:
 *   - lib/supabase/client.ts exports only `uploadToSignedUrl` (storage upload with a server-issued token, needs no session);
 *   - nothing else builds a browser Supabase client (`createBrowserClient`, or supabase-js `createClient` in a client file);
 *   - no client code (a 'use client' file, or a hook under hooks/) calls `.rpc(` or a table query
 *     (`.from('table').select/insert/update/upsert/delete`).
 * Read and write through a server route instead (requireAuthApi + permission gate + orgDb / service client).
 */
import { readFileSync, readdirSync, statSync } from 'fs'
import path from 'path'

const ROOT = path.join(__dirname, '../..')
const rel = (p: string) => path.relative(ROOT, p).split(path.sep).join('/')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '__tests__' || name.startsWith('.')) continue
    const p = path.join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

const FILES = ['app', 'components', 'hooks', 'lib'].flatMap((d) => walk(path.join(ROOT, d))).map((p) => ({ file: rel(p), text: readFileSync(p, 'utf8') }))
// A client module: marked 'use client', or a hook (hooks/ only runs in components). Server components under components/ query
// with the server clients and are not client code.
const isClient = (f: { file: string; text: string }) => /^\s*(['"])use client\1/m.test(f.text.slice(0, 400)) || f.file.startsWith('hooks/')

/** Client files that may build a supabase-js client for AUTH only (never a table): the reset-password page sets the session from the email link. */
const AUTH_ONLY_CLIENTS = new Set(['app/reset-password/ResetPasswordForm.tsx'])

const TABLE_QUERY = /\.from\(\s*['"`][A-Za-z0-9_]+['"`]\s*\)\s*\.(select|insert|update|upsert|delete)\s*\(/
const RPC = /\.rpc\(\s*['"`]/

test('lib/supabase/client.ts exposes only the signed storage upload', () => {
  const src = readFileSync(path.join(ROOT, 'lib/supabase/client.ts'), 'utf8')
  const exported = Array.from(src.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z0-9_]+)/gm)).map((m) => m[1])
  expect(exported).toEqual(['uploadToSignedUrl'])
  expect(src).not.toMatch(/\.from\(\s*['"`]/)
  expect(src).not.toMatch(/createBrowserClient/)
})

test('nothing imports the removed browser client', () => {
  const bad = FILES.filter((f) => /\b(createClientBrowser|getClientBrowser)\b/.test(f.text) && f.file !== 'lib/supabase/client.ts').map((f) => f.file)
  expect(bad).toEqual([])
  const badImports = FILES.filter((f) => /import\s*\{[^}]*\bcreateClient\b[^}]*\}\s*from\s*['"]@\/lib\/supabase\/client['"]/.test(f.text)).map((f) => f.file)
  expect(badImports).toEqual([])
})

test('no other file builds a browser Supabase client', () => {
  const ssr = FILES.filter((f) => /createBrowserClient/.test(f.text)).map((f) => f.file)
  expect(ssr).toEqual([])
  const jsInClient = FILES.filter((f) => isClient(f) && /from\s*['"]@supabase\/supabase-js['"]/.test(f.text) && /\bcreateClient\b/.test(f.text) && !AUTH_ONLY_CLIENTS.has(f.file)).map((f) => f.file)
  expect(jsInClient).toEqual([])
})

test('client code makes no table query or rpc call', () => {
  const bad: string[] = []
  for (const f of FILES) {
    if (!isClient(f)) continue
    const lines = f.text.split('\n')
    lines.forEach((line, i) => {
      // Join a chained call split over two lines (`.from('x')\n  .select(`).
      const joined = line + ' ' + (lines[i + 1] ?? '').trim()
      if (TABLE_QUERY.test(joined) || RPC.test(line)) bad.push(`${f.file}:${i + 1}`)
    })
  }
  expect(bad).toEqual([])
})

test('the auth-only client files really are auth-only', () => {
  for (const file of Array.from(AUTH_ONLY_CLIENTS)) {
    const src = readFileSync(path.join(ROOT, file), 'utf8')
    expect(src).not.toMatch(TABLE_QUERY)
    expect(src).not.toMatch(RPC)
    expect(src).not.toMatch(/\.from\(\s*['"`]/)
  }
})

test('the guard catches the patterns it bans (self-test)', () => {
  expect(TABLE_QUERY.test(`await supabase.from('work_orders') .insert({})`)).toBe(true)
  expect(TABLE_QUERY.test(`supabase.from("leads").select('id')`)).toBe(true)
  expect(RPC.test(`supabase.rpc('get_user_org_id')`)).toBe(true)
  expect(TABLE_QUERY.test(`Array.from(new Set(ids))`)).toBe(false)
  expect(TABLE_QUERY.test(`storage.from(bucket).uploadToSignedUrl(p, t, f)`)).toBe(false)
})
