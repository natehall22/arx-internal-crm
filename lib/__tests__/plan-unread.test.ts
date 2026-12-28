/** @jest-environment node */
/**
 * The plan could not be read. One blip never takes a part away (both loaders share one retry and one fallback), and a real failure is
 * said as "try again", never "your company does not have it"; a cron that skipped a company for it ends as failed.
 */
import { loadOrgFeatures } from '@/lib/org-features'
import { getOrgFeatureState, orgFeatureChecker, orgFeatureOffResponse, requireOrgFeaturePage } from '@/lib/org-features-server'
import { loadOrgProfile } from '@/lib/org-profile'
import { featureRefusal } from '@/lib/reporting/run'

const ARX_ROW = { features: { softWash: true, servicePlans: true, quickbooks: true }, profile: null, entitlements: null }
const PRECISION_ROW = {
  features: { timeTracking: true, projectTools: true, servicePlans: true }, profile: { id: 'lawn_landscape', version: 6 },
  entitlements: { canvassing: true, incentives: true, timeTracking: true, projectTools: true, servicePlans: true, quickbooks: true, insurance: false, texting: false },
}
let row: Record<string, unknown>
/** How many of the next reads that ask for the plan fail (the fallback read of the profile alone always works). */
let planFails = 0
let otherFails = false
const client = {
  from: () => {
    let cols = ''
    const q = {
      select: (c: string) => { cols = c; return q },
      eq: () => q,
      maybeSingle: async () => {
        if (cols.includes('plan_entitlements') && planFails > 0) { planFails -= 1; return { data: null, error: { message: 'connection reset' } } }
        if (!cols.includes('plan_entitlements') && otherFails) return { data: null, error: { message: 'connection reset' } }
        return { data: row, error: null }
      },
    }
    return q
  },
} as never
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => client }))
jest.mock('@/lib/demo-org', () => ({ ...jest.requireActual('@/lib/demo-org'), isDemoOrg: async () => false }))
jest.mock('next/navigation', () => ({ redirect: (to: string) => { throw new Error(`REDIRECT ${to}`) }, notFound: () => { throw new Error('NOT_FOUND') } }))
jest.mock('@/components/Nav', () => ({ __esModule: true, default: () => null }))

let spy: jest.SpyInstance
beforeEach(() => { planFails = 0; otherFails = false; spy = jest.spyOn(console, 'error').mockImplementation(() => undefined) })
afterEach(() => spy.mockRestore())

describe.each([['the original company', ARX_ROW], ['the founder company', PRECISION_ROW]])('%s', (_n, saved) => {
  it('one failed read changes nothing, for the features and for the profile alike', async () => {
    row = saved
    const [features, profile] = [await loadOrgFeatures(client, 'o1'), await loadOrgProfile(client, 'o1')]
    planFails = 1
    expect(await loadOrgFeatures(client, 'o1')).toEqual(features)
    planFails = 1
    const after = await loadOrgProfile(client, 'o1')
    expect(after).toEqual(profile)
    expect(after.features).toMatchObject({ payroll: true, jobCosts: true, fullReports: true })
    expect(after.planUnread).toBeUndefined()
  })
})

it('the plan stays unreadable: roofing keeps its parts, any other company is closed, and both loaders agree', async () => {
  for (const [saved, on] of [[ARX_ROW, true], [PRECISION_ROW, false]] as const) {
    row = saved
    planFails = 2
    const profile = await loadOrgProfile(client, 'o1')
    planFails = 2
    expect(await loadOrgFeatures(client, 'o1')).toEqual(profile.features)
    expect([profile.features.payroll, profile.features.jobCosts, profile.features.fullReports]).toEqual([on, on, on])
    expect(profile.planUnread).toBe(true)
  }
})

it('a refusal because the plan is unreadable says "try again" (API, reports, page), never that the company does not have it', async () => {
  row = PRECISION_ROW
  planFails = 99
  const res = await orgFeatureOffResponse('o1', 'payroll')
  expect(res?.status).toBe(503)
  const body = await res?.json()
  expect(body.code).toBe('plan_unread')
  expect(body.error).toMatch(/Try again/)
  expect(body.error).not.toMatch(/plan\b|does not have/)
  expect(featureRefusal({ planUnread: true }, 'your company does not have it')).toMatchObject({ status: 503, message: body.error })
  expect(featureRefusal({}, 'your company does not have it')).toMatchObject({ status: 403, message: 'your company does not have it' })
  expect((await getOrgFeatureState('o1')).entitled).toBeUndefined()
  const { renderToStaticMarkup } = await import('react-dom/server')
  jest.doMock('@/lib/auth', () => ({ requireAuth: async () => ({ profile: { id: 'u1', org_id: 'o1' } }) }))
  const Page = (await import('@/app/not-in-plan/page')).default
  const html = renderToStaticMarkup(await Page({ searchParams: { part: 'payroll' } }))
  expect(html).toContain('Try again')
  expect(html).not.toMatch(/Not in your plan/i)
})

it('a cron checker reports the companies it could not check, and only those', async () => {
  row = PRECISION_ROW
  const unread = new Set<string>()
  expect(await orgFeatureChecker('payroll', unread)('o1')).toBe(true)
  row = { ...PRECISION_ROW, entitlements: { ...PRECISION_ROW.entitlements, payroll: false } }
  expect(await orgFeatureChecker('payroll', unread)('o2')).toBe(false)
  expect(unread.size).toBe(0)
  planFails = 99
  expect(await orgFeatureChecker('payroll', unread)('o3')).toBe(false)
  expect(Array.from(unread)).toEqual(['o3'])
})

it('exactly two failed reads, then the database is back: the one answer is used, so it is never called "turned off"', async () => {
  row = PRECISION_ROW
  planFails = 2
  expect((await orgFeatureOffResponse('o1', 'payroll'))?.status).toBe(503)
  expect(planFails).toBe(0) // the blip is over: a second look would have said "turned off"
  planFails = 2
  await expect(requireOrgFeaturePage('o1', 'payroll')).rejects.toThrow('REDIRECT /not-in-plan?part=payroll')
  planFails = 2
  const unread = new Set<string>()
  expect(await orgFeatureChecker('payroll', unread)('o1')).toBe(false)
  expect(Array.from(unread)).toEqual(['o1'])
  expect(planFails).toBe(0)
})

it('a company that is not roofing keeps its own words while its plan is unreadable; every part stays closed', async () => {
  row = PRECISION_ROW
  const usual = await loadOrgProfile(client, 'o1')
  planFails = 2
  const blip = await loadOrgProfile(client, 'o1')
  expect(blip.id).toBe('lawn_landscape')
  expect(blip).toEqual({ ...usual, features: blip.features, planUnread: true })
  expect(Object.values(blip.features).some(Boolean)).toBe(false)
  planFails = 2
  expect((await getOrgFeatureState('o1')).profileId).toBe('lawn_landscape')
})
