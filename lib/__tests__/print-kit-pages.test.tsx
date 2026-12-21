/** @jest-environment node */
import { renderToStaticMarkup } from 'react-dom/server'

const redirect = jest.fn((to: string) => { throw new Error(`REDIRECT:${to}`) })
jest.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }))
jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }))
jest.mock('@/components/Nav', () => ({ __esModule: true, default: () => <nav /> }))
jest.mock('@/components/admin/SettingsBackLink', () => ({ __esModule: true, default: () => null }))
jest.mock('@/lib/auth', () => ({ requireAuth: async () => ({ profile: { role: 'owner', org_id: 'o1' } }) }))
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { name: 'Precision', settings: {} } }) }) }) }) }),
}))
const profileMock = jest.fn()
jest.mock('@/lib/org-profile', () => ({ loadOrgProfile: () => profileMock() }))
const brandMock = jest.fn()
jest.mock('@/lib/org-brand', () => ({ getOrgBrand: () => brandMock(), usesOriginalCompanyAssets: (b: { original: boolean }) => b.original }))
jest.mock('@/lib/org-features', () => ({ loadOrgFeatures: async () => ({ softWash: false }) }))
jest.mock('@/lib/files/files-object', () => ({ orgLogoHref: () => null }))

import PrintKitPage from '@/app/admin/print-kit/page'
import AppointmentCardsPage from '@/app/admin/print-kit/appointment-cards/page'

beforeEach(() => { redirect.mockClear(); profileMock.mockReset(); brandMock.mockReset() })

describe('print kit pages for a company that is not the original roofing brand', () => {
  it('the index is the plain empty message, no tools, no roofing words', async () => {
    profileMock.mockReturnValue({ id: 'roofing', label: 'Roofing', terms: { inspection: 'Inspection' } })
    brandMock.mockReturnValue({ original: false })
    const html = renderToStaticMarkup(await PrintKitPage())
    expect(html).toContain('Nothing to print yet.')
    expect(html).not.toMatch(/Appointment Cards|Door Drop|inspection|roof/i)
  })
  it('the cards page redirects back to the index', async () => {
    profileMock.mockReturnValue({ id: 'roofing', label: 'Roofing', terms: { inspection: 'Inspection' } })
    brandMock.mockReturnValue({ original: false })
    await expect(AppointmentCardsPage()).rejects.toThrow('REDIRECT:/admin/print-kit')
  })
  it('the original roofing company still gets its tools', async () => {
    profileMock.mockReturnValue({ id: 'roofing', label: 'Roofing', terms: { inspection: 'Inspection' } })
    brandMock.mockReturnValue({ original: true })
    const html = renderToStaticMarkup(await PrintKitPage())
    expect(html).toContain('Appointment Cards')
    expect(html).not.toContain('Nothing to print yet.')
  })
})
