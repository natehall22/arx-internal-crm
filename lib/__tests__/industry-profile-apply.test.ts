/** @jest-environment node */
import { DEFAULT_ORG_TRADES } from '@/lib/org-trades'
import { ORG_FEATURE_KEYS } from '@/lib/org-features'

const calls: string[] = []
let storedSettings: { features: unknown; profile?: unknown } = { features: {} }
let trades: unknown = [...DEFAULT_ORG_TRADES]
let failProfileWrite = false

jest.mock('@/lib/org-features', () => {
  const actual = jest.requireActual('@/lib/org-features')
  return { ...actual, readOrgFeatureSettings: async () => storedSettings }
})
jest.mock('@/lib/org-trades-admin', () => {
  const actual = jest.requireActual('@/lib/org-trades-admin')
  return {
    ...actual,
    readOrgTradesForSeed: async () => trades,
    applyOrgTradesSeed: async (_c: unknown, _o: string, _u: string, plan: { insert: unknown[]; update: unknown[]; deactivate: unknown[] }) => {
      calls.push(`trades +${plan.insert.length} on${plan.update.length} off${plan.deactivate.length}`)
    },
  }
})
jest.mock('@/lib/org-settings', () => ({
  mergeOrgSettings: async (_c: unknown, _o: string, set: Record<string, unknown>, opts: { path?: string[]; remove?: string[] }) => {
    calls.push(`merge ${JSON.stringify(opts.path)} set=${JSON.stringify(set)} remove=${(opts.remove ?? []).length}`)
    if (failProfileWrite && opts.path?.[0] === 'profile') return { error: 'boom' }
    return { error: null }
  },
}))

import { applyIndustryProfile } from '@/lib/org-profile-server'

beforeEach(() => {
  calls.length = 0
  storedSettings = { features: {} }
  trades = [...DEFAULT_ORG_TRADES]
  failProfileWrite = false
})

describe('applyIndustryProfile', () => {
  it('trades (add-only) first, then the profile key last; feature switches untouched by default', async () => {
    const { plan } = await applyIndustryProfile({} as never, 'org-1', 'u1', 'lawn_landscape')
    expect(calls).toEqual(['trades +5 on0 off0', 'merge ["profile"] set={"id":"lawn_landscape","version":13} remove=0'])
    expect(plan.to.id).toBe('lawn_landscape')
  })

  it('resetFeatures removes only the saved switch keys, before the profile key', async () => {
    storedSettings = { features: { canvassing: true } }
    await applyIndustryProfile({} as never, 'org-1', 'u1', 'lawn_landscape', { resetFeatures: true })
    // Every switch key is removed (one per feature in lib/org-features.ts).
    expect(calls.slice(1)).toEqual([`merge ["features"] set={} remove=${ORG_FEATURE_KEYS.length}`, 'merge ["profile"] set={"id":"lawn_landscape","version":13} remove=0'])
  })

  it('trades table missing: trades skipped, profile still recorded', async () => {
    trades = null
    await applyIndustryProfile({} as never, 'org-1', 'u1', 'exterior_cleaning')
    expect(calls).toEqual(['merge ["profile"] set={"id":"exterior_cleaning","version":10} remove=0'])
  })

  it('a failed profile write throws (the old profile keeps showing; re-run is safe)', async () => {
    failProfileWrite = true
    await expect(applyIndustryProfile({} as never, 'org-1', 'u1', 'lawn_landscape')).rejects.toThrow('profile: boom')
  })
})

describe('the company has no door to switch its own profile', () => {
  it('the old owner route is gone and nothing in the app calls it', () => {
    const fs = require('fs') as typeof import('fs')
    const path = require('path') as typeof import('path')
    expect(fs.existsSync(path.join(process.cwd(), 'app/api/admin/industry-profile/route.ts'))).toBe(false)
    const walk = (dir: string, hits: string[]) => {
      for (const e of fs.readdirSync(path.join(process.cwd(), dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) {
          if (e.name !== '__tests__' && e.name !== 'node_modules') walk(rel, hits)
        }
        else if (/\.(ts|tsx)$/.test(e.name) && /api\/admin\/industry-profile/.test(fs.readFileSync(path.join(process.cwd(), rel), 'utf8'))) hits.push(rel)
      }
    }
    const hits: string[] = []
    for (const d of ['app', 'components', 'lib', 'hooks']) walk(d, hits)
    expect(hits).toEqual([])
  })
})
