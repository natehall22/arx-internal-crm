/** @jest-environment node */
/**
 * H1 (edge audit 2026-12-23): the browser never holds the sign-in session (httpOnly cookie; no token to page JavaScript), so
 * any database call from page code runs as anonymous and fails. A dozen screens were silently broken that way. This guard
 * fails on any new one:
 *   - lib/supabase/client.ts exports only `uploadToSignedUrl` (storage upload with a server-issued token, needs no session);
 *   - a Supabase client (supabase-js `createClient`, anything from `@supabase/ssr`) is built only in server code: app/api/**,
 *     a route handler, a server component, a 'use server' / `import 'server-only'` file, or the short SERVER_CLIENT_FILES
 *     allowlist. So a plain helper file imported by a client screen cannot build one either, whatever its query looks like;
 *   - client code never imports the server Supabase helpers;
 *   - no client code (a 'use client' file, or a hook under hooks/) calls `.rpc(` or a table query
 *     (`.from(anything).select/insert/update/upsert/delete`, chains split over lines included).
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

// Any argument (a literal or a variable), any whitespace or line breaks between the calls.
const TABLE_QUERY = /\.from\(\s*[^()]*?\s*\)\s*\.(select|insert|update|upsert|delete)\s*\(/
const TABLE_QUERY_G = new RegExp(TABLE_QUERY.source, 'g')
const RPC = /\.rpc\(/
const RPC_G = /\.rpc\(/g
const lineOf = (text: string, index: number) => text.slice(0, index).split('\n').length

/**
 * Non-API server files that build a Supabase client, each for a stated reason. Adding a file here needs a reason that holds:
 * it must never be imported by client code (the import test below also checks the helpers).
 */
const SERVER_CLIENT_FILES = new Map<string, string>([
  ['lib/hq/access.ts', 'HQ sign-in check, server only'],
  ['lib/auth.ts', 'session check (requireAuth / requireAuthApi), server only'],
  ['lib/supabase-api-request-auth.ts', 'bearer-token check for API callers, server only'],
  ['lib/supabase/active-session.ts', 'session lookup, server only'],
  ['lib/supabase/server.ts', 'server client'],
  ['lib/supabase/request-client.ts', 'per-request server client'],
  ['lib/supabase/service.ts', 'service client'],
  ['lib/supabase/client.ts', 'signed storage upload only (pinned by the first test)'],
  ['app/reset-password/ResetPasswordForm.tsx', 'auth only: sets the session from the email link (pinned by the auth-only test)'],
])
const SERVER_HELPERS = /from\s*['"]@\/lib\/(?:auth|supabase-api-request-auth|supabase\/(?:server|service|request-client|active-session))['"]/

/** Server code: API routes, route handlers, server components under app/, and files marked 'use server' or 'server-only'. */
const isServerOnly = (f: { file: string; text: string }) =>
  f.file.startsWith('app/api/') ||
  /(^|\/)route\.tsx?$/.test(f.file) ||
  /^\s*import\s+['"]server-only['"]/m.test(f.text) ||
  /^\s*(['"])use server\1/m.test(f.text.slice(0, 400)) ||
  (f.file.startsWith('app/') && /(^|\/)(page|layout|template|not-found|default|loading)\.tsx?$/.test(f.file) && !isClient(f))

/** Builds a Supabase client: a value import of createClient from supabase-js (aliased too), a namespace / require / dynamic import of it, or anything from @supabase/ssr. */
const BUILDS_CLIENT = [
  /import\s*\{[^}]*\bcreateClient\b[^}]*\}\s*from\s*['"]@supabase\/supabase-js['"]/,
  /import\s+\*\s+as\s+\w+\s+from\s*['"]@supabase\/supabase-js['"]/,
  /(?:require|import)\(\s*['"]@supabase\/supabase-js['"]\s*\)/,
  /from\s*['"]@supabase\/ssr['"]|(?:require|import)\(\s*['"]@supabase\/ssr['"]\s*\)/,
  /\bcreateBrowserClient\b/,
]
const buildsClient = (text: string) => BUILDS_CLIENT.some((re) => re.test(text.replace(/import\s+type\s*\{[^}]*\}\s*from\s*['"][^'"]+['"]/g, '')))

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

test('a Supabase client is built only in server code or an allowlisted file', () => {
  const bad = FILES.filter((f) => buildsClient(f.text) && !isServerOnly(f) && !SERVER_CLIENT_FILES.has(f.file)).map((f) => f.file)
  expect(bad).toEqual([])
  // createBrowserClient (@supabase/ssr) is never allowed, server or not.
  expect(FILES.filter((f) => /\bcreateBrowserClient\b/.test(f.text)).map((f) => f.file)).toEqual([])
  // Every allowlisted file still exists and still needs its entry.
  for (const file of Array.from(SERVER_CLIENT_FILES.keys())) {
    const f = FILES.find((x) => x.file === file)
    expect([file, Boolean(f && buildsClient(f.text))]).toEqual([file, true])
  }
})

test('client code never imports the server Supabase helpers', () => {
  const bad = FILES.filter((f) => isClient(f) && SERVER_HELPERS.test(f.text)).map((f) => f.file)
  expect(bad).toEqual([])
})

test('client code makes no table query or rpc call', () => {
  const bad: string[] = []
  for (const f of FILES) {
    if (!isClient(f)) continue
    for (const m of Array.from(f.text.matchAll(TABLE_QUERY_G))) bad.push(`${f.file}:${lineOf(f.text, m.index ?? 0)}`)
    for (const m of Array.from(f.text.matchAll(RPC_G))) bad.push(`${f.file}:${lineOf(f.text, m.index ?? 0)}`)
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
  // A variable table name and a chain split over lines.
  expect(TABLE_QUERY.test(`supabase.from(table).update({ a: 1 })`)).toBe(true)
  expect(TABLE_QUERY.test(`supabase\n    .from('leads')\n    .select('id')`)).toBe(true)
  // Client building: aliased, namespace, require, ssr; a type-only import is not.
  expect(buildsClient(`import { createClient as mk } from '@supabase/supabase-js'`)).toBe(true)
  expect(buildsClient(`import * as sb from '@supabase/supabase-js'`)).toBe(true)
  expect(buildsClient(`const { createClient } = require('@supabase/supabase-js')`)).toBe(true)
  expect(buildsClient(`import { createServerClient } from '@supabase/ssr'`)).toBe(true)
  expect(buildsClient(`import type { SupabaseClient } from '@supabase/supabase-js'`)).toBe(false)
  // Server zones.
  expect(isServerOnly({ file: 'app/api/x/route.ts', text: '' })).toBe(true)
  expect(isServerOnly({ file: 'app/x/page.tsx', text: '' })).toBe(true)
  expect(isServerOnly({ file: 'app/x/page.tsx', text: "'use client'\n" })).toBe(false)
  expect(isServerOnly({ file: 'lib/helper.ts', text: '' })).toBe(false)
  expect(isServerOnly({ file: 'lib/helper.ts', text: "import 'server-only'\n" })).toBe(true)
})
