/** Runs public/crew-sw.js against a fake worker scope: the crew day page opens with no signal from its saved copy, and nothing else is touched. */
import { readFileSync } from 'fs'
import { join } from 'path'
import vm from 'vm'

import { CANVASS_SW_SCOPE, CREW_META_CACHE, CREW_MY_CACHE_PREFIX, CREW_OWNER_KEY, CREW_PAGE_CACHE, CREW_STATIC_CACHE, CREW_SW_KILL_URL, crewSwScopeFor } from '@/lib/service-worker-scope'

type Handler = (e: unknown) => void
const SRC = readFileSync(join(process.cwd(), 'public/crew-sw.js'), 'utf8')

function load(seed: Record<string, Record<string, unknown>> = {}) {
  const handlers: Record<string, Handler> = {}
  const stores: Record<string, Map<string, unknown>> = {}
  for (const [n, rows] of Object.entries(seed)) stores[n] = new Map(Object.entries(rows))
  const key = (req: { url?: string } | string) => (typeof req === 'string' ? req : req.url!)
  const open = async (name: string) => {
    const m = (stores[name] ??= new Map())
    return {
      put: async (req: { url?: string } | string, res: unknown) => { m.set(key(req), res) },
      match: async (req: { url?: string } | string) => m.get(key(req)),
      keys: async () => Array.from(m.keys()).map((url) => ({ url })),
      delete: async (req: { url?: string } | string) => m.delete(key(req)),
    }
  }
  const sandbox: Record<string, unknown> = {
    self: { location: { origin: 'https://crm.test' }, addEventListener: (n: string, h: Handler) => { handlers[n] = h }, skipWaiting: jest.fn(), clients: { claim: jest.fn(async () => undefined) }, registration: { unregister: jest.fn(async () => true) } },
    caches: {
      open,
      keys: async () => Object.keys(stores),
      delete: async (n: string) => delete stores[n],
      match: async (req: string, o?: { cacheName?: string }) => (o?.cacheName ? stores[o.cacheName]?.get(req) : undefined),
    },
    fetch: jest.fn(),
    Response: class { body: string; status: number; constructor(b: string, i: { status: number }) { this.body = b; this.status = i.status } },
    URL,
    console,
    Promise,
  }
  vm.runInNewContext(SRC, sandbox)
  return { handlers, stores, sandbox }
}
const resp = (o: Record<string, unknown> = {}) => ({ status: 200, redirected: false, type: 'basic', clone() { return this }, ...o })
async function run(url: string, response: unknown, mode = 'navigate', seed: Record<string, Record<string, unknown>> = {}) {
  const { handlers, stores, sandbox } = load(seed)
  if (response instanceof Error) (sandbox.fetch as jest.Mock).mockRejectedValue(response)
  else (sandbox.fetch as jest.Mock).mockResolvedValue(response)
  let responded: Promise<unknown> | null = null
  const waits: Promise<unknown>[] = []
  handlers.fetch({ request: { url, method: 'GET', mode }, respondWith: (p: Promise<unknown>) => { responded = p }, waitUntil: (p: Promise<unknown>) => waits.push(p) })
  const answer: unknown = responded ? await responded : null
  await Promise.all(waits)
  return { intercepted: responded !== null, stores, answer }
}

describe('crew-sw.js', () => {
  const PAGE = 'https://crm.test/crew/day/abc123'
  it('saves the crew day page on a good answer (network first)', async () => {
    const r = await run(PAGE, resp())
    expect(r.stores[CREW_PAGE_CACHE].has(PAGE)).toBe(true)
  })
  it('with no signal, opens the saved copy', async () => {
    const saved = { saved: true }
    const r = await run(PAGE, new TypeError('Failed to fetch'), 'navigate', { [CREW_PAGE_CACHE]: { [PAGE]: saved } })
    expect(r.answer).toBe(saved)
  })
  it('with no signal and nothing saved, a plain "No signal" page (503), never a browser error', async () => {
    const r = await run(PAGE, new TypeError('Failed to fetch'))
    expect((r.answer as { status: number }).status).toBe(503)
    expect((r.answer as { body: string }).body).toContain('No signal')
  })
  it('signed out / sent elsewhere: the saved copy is forgotten', async () => {
    const r = await run('https://crm.test/my-day', resp({ redirected: true }), 'navigate', { [CREW_PAGE_CACHE]: { 'https://crm.test/my-day': {} } })
    expect(r.stores[CREW_PAGE_CACHE].size).toBe(0)
    // A navigation fetched by a worker gets the redirect itself (opaqueredirect), not the login page.
    const o = await run('https://crm.test/my-day', resp({ type: 'opaqueredirect', status: 0 }), 'navigate', { [CREW_PAGE_CACHE]: { 'https://crm.test/my-day': {} } })
    expect(o.stores[CREW_PAGE_CACHE].size).toBe(0)
  })
  it('static files: cache first, saved on first use', async () => {
    const r = await run('https://crm.test/_next/static/chunks/a.js', resp(), 'no-cors')
    expect(r.stores[CREW_STATIC_CACHE].size).toBe(1)
  })
  it.each([
    ['an API call', 'https://crm.test/api/crew/day/abc/clock', 'cors'],
    ['another host', 'https://maps.googleapis.com/x', 'cors'],
    ['a CRM page outside the crew scopes', 'https://crm.test/today', 'navigate'],
    ['the canvass app', 'https://crm.test/canvass', 'navigate'],
  ])('never touches %s', async (_n, url, mode) => {
    const r = await run(url, resp(), mode)
    expect(r.intercepted).toBe(false)
  })
  it('activating deletes only its OWN old caches (never the canvass worker’s)', async () => {
    const { handlers, stores } = load({ 'crew-pages-v0': {}, [CREW_PAGE_CACHE]: {}, 'canvass-v5': {}, 'canvass-runtime-v5': {} })
    const waits: Promise<unknown>[] = []
    handlers.activate({ waitUntil: (p: Promise<unknown>) => waits.push(p) })
    await Promise.all(waits)
    expect(Object.keys(stores).sort()).toEqual([CREW_PAGE_CACHE, 'canvass-runtime-v5', 'canvass-v5'].sort())
  })
  it('never touches page storage (the outbox and the photo queue live there)', () => {
    expect(SRC).not.toMatch(/deleteDatabase|indexedDB|localStorage/)
  })
})

describe('crew worker scope', () => {
  it('texted links and My day only; never the dev harness, Today or the canvass scope', () => {
    expect(crewSwScopeFor('/crew/day/abc')).toBe('/crew/day/')
    expect(crewSwScopeFor('/my-day')).toBe('/my-day')
    expect(crewSwScopeFor('/dev-harness/crew-day-flow')).toBeNull()
    expect(crewSwScopeFor('/today')).toBeNull()
    expect(crewSwScopeFor('/canvass')).toBeNull()
    for (const s of ['/crew/day/', '/my-day']) expect(s.startsWith(CANVASS_SW_SCOPE) || CANVASS_SW_SCOPE.startsWith(s)).toBe(false)
  })
  it('the cache names match the worker file', () => {
    expect(SRC).toContain(`'${CREW_PAGE_CACHE}'`)
    expect(SRC).toContain(`'${CREW_STATIC_CACHE}'`)
  })
})

describe('crew-sw.js — My day per person, kill switch', () => {
  const MY = 'https://crm.test/my-day'
  const owner = (id: string) => ({ [CREW_META_CACHE]: { [CREW_OWNER_KEY]: { text: async () => id } } })
  it('with no signal, My day opens only the signed-in person’s own copy — never another lead’s, never by address alone', async () => {
    const a = { day: 'lead A' }
    const b = { day: 'lead B' }
    const seed = { [CREW_PAGE_CACHE]: { [MY]: a }, [`${CREW_MY_CACHE_PREFIX}lead-a`]: { [MY]: a }, [`${CREW_MY_CACHE_PREFIX}lead-b`]: { [MY]: b } }
    expect((await run(MY, new TypeError('Failed to fetch'), 'navigate', { ...seed, ...owner('lead-b') })).answer).toBe(b)
    const nobody = await run(MY, new TypeError('Failed to fetch'), 'navigate', seed)
    expect((nobody.answer as { status: number }).status).toBe(503) // nobody known on this phone (signed out): nothing opens
  })
  it('kill switch: { off: true } unregisters the worker and deletes every crew- cache (never the canvass ones)', async () => {
    const { handlers, stores, sandbox } = load({ [CREW_PAGE_CACHE]: { x: 1 }, [`${CREW_MY_CACHE_PREFIX}u1`]: { x: 1 }, 'canvass-v5': {} })
    ;(sandbox.fetch as jest.Mock).mockImplementation(async (u: string) => (u === CREW_SW_KILL_URL ? { ok: true, json: async () => ({ off: true }) } : resp()))
    const waits: Promise<unknown>[] = []
    handlers.activate({ waitUntil: (p: Promise<unknown>) => waits.push(p) })
    await Promise.all(waits)
    expect(Object.keys(stores)).toEqual(['canvass-v5'])
    expect((sandbox.self as { registration: { unregister: jest.Mock } }).registration.unregister).toHaveBeenCalled()
  })
  it('kill switch off (or no signal): nothing changes', async () => {
    const { handlers, stores, sandbox } = load({ [CREW_PAGE_CACHE]: { x: 1 } })
    ;(sandbox.fetch as jest.Mock).mockImplementation(async () => ({ ok: true, json: async () => ({ off: false }) }))
    const waits: Promise<unknown>[] = []
    handlers.activate({ waitUntil: (p: Promise<unknown>) => waits.push(p) })
    await Promise.all(waits)
    expect(Object.keys(stores)).toEqual([CREW_PAGE_CACHE])
  })
})
