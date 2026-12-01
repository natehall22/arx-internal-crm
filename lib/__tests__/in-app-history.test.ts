import { canGoBackInApp, inAppNavigationCount, noteInAppNavigation, notePop, resetInAppHistory } from '@/lib/in-app-history'

const base = { origin: 'https://x.test', currentPath: '/admin/s/jobs' }

describe('canGoBackInApp', () => {
  beforeEach(() => resetInAppHistory())
  it('goes back after an in-app navigation', () => {
    expect(canGoBackInApp({ ...base, navCount: 1, referrer: '' })).toBe(true)
  })
  it('goes back when the page was opened from another page of this site', () => {
    expect(canGoBackInApp({ ...base, navCount: 0, referrer: 'https://x.test/ops' })).toBe(true)
  })
  it('uses the parent when opened directly, from elsewhere, or from itself', () => {
    expect(canGoBackInApp({ ...base, navCount: 0, referrer: '' })).toBe(false)
    expect(canGoBackInApp({ ...base, navCount: 0, referrer: 'https://google.com/' })).toBe(false)
    expect(canGoBackInApp({ ...base, navCount: 0, referrer: 'https://x.test/admin/s/jobs/' })).toBe(false)
    expect(canGoBackInApp({ ...base, navCount: 0, referrer: 'garbage' })).toBe(false)
  })
  it('counts navigations and ignores the pathname change a browser back causes', () => {
    noteInAppNavigation(1000)
    noteInAppNavigation(2000)
    expect(inAppNavigationCount()).toBe(2)
    notePop(5000)
    noteInAppNavigation(5100)
    expect(inAppNavigationCount()).toBe(1)
    notePop(9000)
    expect(inAppNavigationCount()).toBe(0)
  })
})
