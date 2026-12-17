/** @jest-environment node */
/** lib/per-request.ts: React's request-scoped cache in the Next server runtime, a plain call (no memo at all) where React has none. */
describe('perRequest', () => {
  afterEach(() => jest.resetModules())

  test('no React.cache (node jest): a plain call, nothing memoized', () => {
    jest.isolateModules(() => {
      jest.doMock('react', () => ({}))
      const { perRequest } = require('@/lib/per-request') as typeof import('@/lib/per-request')
      let calls = 0
      const f = perRequest((id: string) => ({ id, n: ++calls }))
      expect(f('a')).not.toBe(f('a'))
      expect(calls).toBe(2)
    })
  })

  test('with React.cache: it IS React.cache (request scoping is React\'s, never a module-level map)', () => {
    jest.isolateModules(() => {
      const cache = jest.fn(<F,>(fn: F) => fn)
      jest.doMock('react', () => ({ cache }))
      const { perRequest } = require('@/lib/per-request') as typeof import('@/lib/per-request')
      expect(perRequest).toBe(cache)
    })
  })
})
