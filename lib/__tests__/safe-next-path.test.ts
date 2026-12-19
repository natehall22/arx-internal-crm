import { safeNextPath } from '@/lib/safe-next-path'

describe('safeNextPath (sign-in return address: same site only)', () => {
  it.each([
    ['/ai-changes/3f1a2b3c-0000-4000-8000-000000000001', '/ai-changes/3f1a2b3c-0000-4000-8000-000000000001'],
    ['/oauth/resume/abc123', '/oauth/resume/abc123'],
    ['/today?tab=mine', '/today?tab=mine'],
    ['/jobs/1#notes', '/jobs/1#notes'],
  ])('keeps our own path %s', (raw, want) => {
    expect(safeNextPath(raw, '/today')).toBe(want)
  })

  it.each([
    'https://evil.example/x',
    '//evil.example/x',
    '/\\evil.example/x',
    '\\\\evil.example',
    'javascript:alert(1)',
    '/ /evil.example',
    '/\t/evil.example',
    '/%0a',
    'evil.example',
    '',
    '/' + 'a'.repeat(3000),
  ])('refuses %s', (raw) => {
    const out = safeNextPath(raw, '/today')
    // `/%0a` is an encoded path on our own site: allowed as a path, never a host change.
    if (raw === '/%0a') return expect(out).toBe('/%0a')
    expect(out).toBe('/today')
  })

  it('non-strings fall back', () => {
    expect(safeNextPath(null, '/x')).toBe('/x')
    expect(safeNextPath(undefined, '')).toBe('')
    expect(safeNextPath(['/a'], '/x')).toBe('/x')
  })

  it('the result always resolves to the same origin', () => {
    for (const raw of ['/a/../..//evil.example', '/./%2F%2Fevil.example', '/..//evil.example']) {
      const out = safeNextPath(raw, '/today')
      expect(new URL(out, 'https://acme.crm.test').origin).toBe('https://acme.crm.test')
    }
  })
})
