import { canGoBackInApp, installHistoryMarker, isBlockedBackTarget, PREV_KEY, previousInAppPath, referrerPath } from '@/lib/in-app-history'

function fakeWindow(path: string, state: unknown = null) {
  const entries: Array<{ path: string; state: unknown }> = [{ path, state }]
  let i = 0
  const win = {
    location: { get pathname() { return entries[i].path }, origin: 'https://x.test' },
    history: {
      get state() { return entries[i].state },
      pushState(data: unknown, _u: string, url?: string | URL | null) { entries.splice(i + 1); entries.push({ path: String(url), state: data }); i += 1 },
      replaceState(data: unknown, _u: string, url?: string | URL | null) { entries[i] = { path: url ? String(url) : entries[i].path, state: data } },
    },
  }
  return { win, go: (n: number) => { i += n } }
}

describe('canGoBackInApp', () => {
  const ok = { prev: '/ops', historyLength: 3, currentPath: '/admin/s/jobs' }
  it('allows a known in-app previous page', () => expect(canGoBackInApp(ok)).toBe(true))
  it('needs a recorded previous page and real history', () => {
    expect(canGoBackInApp({ ...ok, prev: undefined })).toBe(false)
    expect(canGoBackInApp({ ...ok, prev: '' })).toBe(false)
    expect(canGoBackInApp({ ...ok, historyLength: 1 })).toBe(false)
    expect(canGoBackInApp({ ...ok, prev: '/admin/s/jobs/' })).toBe(false)
  })
  it('never goes back onto sign-in or create pages', () => {
    for (const p of ['/login', '/oauth/authorize', '/auth/callback', '/api/auth/google', '/portal/enter', '/leads/new', '/work-orders/new', '/proposals/builder', '/signing/templates/new']) {
      expect(isBlockedBackTarget(p)).toBe(true)
      expect(canGoBackInApp({ ...ok, prev: p })).toBe(false)
    }
    expect(isBlockedBackTarget('/leads/abc')).toBe(false)
    expect(isBlockedBackTarget('/newsletter')).toBe(false)
  })
})

describe('referrerPath', () => {
  it('keeps only same-site paths', () => {
    expect(referrerPath('https://x.test/ops?a=1', 'https://x.test')).toBe('/ops')
    expect(referrerPath('https://google.com/', 'https://x.test')).toBe('')
    expect(referrerPath('', 'https://x.test')).toBe('')
    expect(referrerPath('nope', 'https://x.test')).toBe('')
  })
})

describe('installHistoryMarker', () => {
  it('stamps the opening entry with the same-site referrer, or nothing', () => {
    const a = fakeWindow('/a')
    installHistoryMarker(a.win, 'https://x.test/ops')
    expect(previousInAppPath(a.win.history.state)).toBe('/ops')
    const c = fakeWindow('/a')
    ;(c.win.history as { length?: number }).length = 1
    installHistoryMarker(c.win, 'https://x.test/ops')
    expect(previousInAppPath(c.win.history.state)).toBe('')
    const b = fakeWindow('/a')
    installHistoryMarker(b.win, 'https://google.com/')
    expect(previousInAppPath(b.win.history.state)).toBe('')
  })
  it('records the previous page on push, and back / forward never lie', () => {
    const f = fakeWindow('/a')
    installHistoryMarker(f.win, '')
    f.win.history.pushState({ __NA: true }, '', '/b')
    expect(previousInAppPath(f.win.history.state)).toBe('/a')
    f.win.history.pushState(null, '', '/c')
    expect(previousInAppPath(f.win.history.state)).toBe('/b')
    f.go(-1)
    expect(previousInAppPath(f.win.history.state)).toBe('/a')
    f.go(-1)
    expect(previousInAppPath(f.win.history.state)).toBe('')
    f.go(2)
    expect(previousInAppPath(f.win.history.state)).toBe('/b')
  })
  it('keeps the entry\'s previous page across a replace (including the framework replacing its own state)', () => {
    const f = fakeWindow('/a')
    installHistoryMarker(f.win, '')
    f.win.history.pushState(null, '', '/new')
    f.win.history.replaceState({ __NA: true }, '', '/leads/1')
    expect(f.win.history.state).toEqual({ __NA: true, [PREV_KEY]: '/a' })
  })
  it('is idempotent', () => {
    const f = fakeWindow('/a')
    installHistoryMarker(f.win, '')
    installHistoryMarker(f.win, '')
    f.win.history.pushState(null, '', '/b')
    expect(previousInAppPath(f.win.history.state)).toBe('/a')
  })
})
