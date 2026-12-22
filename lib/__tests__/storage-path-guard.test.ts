import { assertPathInOrg, pathInOrg } from '@/lib/files/storage-path-guard'

describe('storage path guard: sign only paths inside the company folder', () => {
  it('own path OK (and the legacy orgs/ prefix)', () => {
    expect(pathInOrg('org-a/jobs/j1/documents/d1_plan.pdf', 'org-a')).toBe(true)
    expect(pathInOrg('orgs/org-a/jobs/j1/x.pdf', 'org-a', { prefix: 'orgs/' })).toBe(true)
    expect(assertPathInOrg('org-a/x.pdf', 'org-a')).toBe('org-a/x.pdf')
  })
  it('foreign prefix refused (including a look-alike company id)', () => {
    expect(pathInOrg('org-b/jobs/j1/documents/d1.pdf', 'org-a')).toBe(false)
    expect(pathInOrg('org-ab/jobs/j1/d.pdf', 'org-a')).toBe(false)
    expect(pathInOrg('jobs/org-a/d.pdf', 'org-a')).toBe(false)
    expect(() => assertPathInOrg('org-b/x.pdf', 'org-a')).toThrow()
  })
  it('traversal and odd shapes refused', () => {
    for (const p of ['org-a/../org-b/x.pdf', 'org-a/./x.pdf', 'org-a//x.pdf', '/org-a/x.pdf', 'org-a/%2e%2e/org-b/x.pdf', 'org-a\\..\\org-b', 'org-a/', '', 'org-a/x?y']) {
      expect(pathInOrg(p, 'org-a')).toBe(false)
    }
    expect(pathInOrg(null, 'org-a')).toBe(false)
    expect(pathInOrg('org-a/x.pdf', '')).toBe(false)
  })
})
