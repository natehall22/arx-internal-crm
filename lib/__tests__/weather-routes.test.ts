/** @jest-environment node */
import { GET } from '@/app/api/weather/route'
import { GET as GET_LIMITS, PUT } from '@/app/api/admin/weather-limits/route'
import { requireAuthApi } from '@/lib/auth'
import { resolveOpsAccess } from '@/lib/ops-access'
import { mergeOrgSettings } from '@/lib/org-settings'
import { loadWeatherCompany } from '@/lib/weather-access'
import { companySpot, fetchGridForecast } from '@/lib/weather-forecast'
import { defaultLimits } from '@/lib/weather-work'

jest.mock('@/lib/auth', () => ({ requireAuthApi: jest.fn() }))
jest.mock('@/lib/ops-access', () => ({ resolveOpsAccess: jest.fn() }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/Chicago' }))
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async () => false }))
jest.mock('@/lib/org-settings', () => ({ mergeOrgSettings: jest.fn(async () => ({ error: null })) }))
jest.mock('@/lib/weather-access', () => ({ loadWeatherCompany: jest.fn() }))
jest.mock('@/lib/weather-forecast', () => ({ companySpot: jest.fn(), fetchGridForecast: jest.fn() }))

const trades = [{ slug: 'roofing', label: 'Roofing' }, { slug: 'drywall', label: 'Drywall' }]
const limits = defaultLimits(true, trades)
const signIn = (role: string, org = 'org-a') => (requireAuthApi as jest.Mock).mockResolvedValue({ authUser: { id: 'u' }, profile: { id: 'u', org_id: org, role } })
const get = (q = '') => new Request(`http://x.test/api/weather${q}`)
const put = (body: unknown, headers: Record<string, string> = {}) => new Request('http://x.test/api/admin/weather-limits', { method: 'PUT', headers, body: JSON.stringify(body) }) as never

beforeEach(() => {
  jest.clearAllMocks()
  ;(loadWeatherCompany as jest.Mock).mockResolvedValue({ scheduling: {}, trades, roofing: true, limits })
  ;(resolveOpsAccess as jest.Mock).mockResolvedValue({ canJobBoard: true })
  ;(companySpot as jest.Mock).mockResolvedValue({ status: 'ok', lat: 1, lng: 2 })
  ;(fetchGridForecast as jest.Mock).mockResolvedValue({ grid: { temperature: { values: [] } }, near: 'Kannapolis' })
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('GET /api/weather', () => {
  it('signed out 401; no job board (field roles) 403 and nothing is read', async () => {
    ;(requireAuthApi as jest.Mock).mockRejectedValue(new Error('no'))
    expect((await GET(get())).status).toBe(401)
    signIn('setter')
    ;(resolveOpsAccess as jest.Mock).mockResolvedValue({ canJobBoard: false })
    expect((await GET(get())).status).toBe(403)
    expect(companySpot).not.toHaveBeenCalled()
  })

  it('reads the signed-in company only; seven days; a failed forecast is "failed" with no days', async () => {
    signIn('operations', 'org-b')
    const ok = await (await GET(get())).json()
    expect(ok.status).toBe('ok')
    expect(ok.days).toHaveLength(7)
    expect(ok.near).toBe('Kannapolis')
    expect((companySpot as jest.Mock).mock.calls[0][1]).toBe('org-b')
    ;(fetchGridForecast as jest.Mock).mockResolvedValue(null)
    expect(await (await GET(get())).json()).toMatchObject({ status: 'failed', days: [] })
    ;(companySpot as jest.Mock).mockResolvedValue({ status: 'no_address' })
    expect(await (await GET(get())).json()).toMatchObject({ status: 'no_address', days: [] })
  })
})

describe('GET /api/weather?company=1', () => {
  it('answers without any outside call; only the roles that can save the address may', async () => {
    signIn('admin')
    expect(await (await GET(get('?company=1'))).json()).toMatchObject({ visitsOn: false, canSetAddress: true })
    signIn('operations')
    expect(await (await GET(get('?company=1'))).json()).toMatchObject({ canSetAddress: false })
    expect(companySpot).not.toHaveBeenCalled()
  })
})

describe('weather limits', () => {
  it.each(['setter', 'closer', 'operations', 'manager'])('%s cannot read or change them', async (role) => {
    signIn(role)
    expect((await GET_LIMITS()).status).toBe(403)
    expect((await PUT(put(limits))).status).toBe(403)
    expect(mergeOrgSettings).not.toHaveBeenCalled()
  })

  it.each(['admin', 'owner'])('%s saves their own company’s limits; bad values and cross-site writes are refused', async (role) => {
    signIn(role, 'org-b')
    expect((await (await GET_LIMITS()).json()).trades).toEqual([{ slug: 'roofing', label: 'Roofing' }])
    expect((await PUT(put({ ...limits, rain: { ...limits.rain, pct: 500 } }))).status).toBe(400)
    expect((await PUT(put(limits, { origin: 'http://evil.test', host: 'x.test', 'sec-fetch-site': 'cross-site' }))).status).toBe(403)
    expect(mergeOrgSettings).not.toHaveBeenCalled()
    expect((await PUT(put(limits))).status).toBe(200)
    expect((mergeOrgSettings as jest.Mock).mock.calls[0].slice(1)).toEqual(['org-b', { weather: limits }, { path: ['scheduling'] }])
  })
})
