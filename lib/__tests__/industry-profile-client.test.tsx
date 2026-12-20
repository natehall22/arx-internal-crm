/** @jest-environment jsdom */
import { render, renderHook, screen } from '@testing-library/react'

import OrgProfileCard from '@/components/admin/OrgProfileCard'
import { resetOrgFeaturesCacheForTests, useOrgFeatures, useOrgProfile } from '@/hooks/useOrgFeatures'
import { INDUSTRY_PROFILE_IDS, INDUSTRY_PROFILES } from '@/lib/industry-profiles'
import { clientOrgProfile, resolveOrgProfile } from '@/lib/org-profile'
import { PRODUCT_NAME } from '@/lib/product'
import { DEFAULT_ORG_FEATURES } from '@/lib/org-features'
import { visibleNav } from '@/lib/nav-config'
import { readFileSync } from 'fs'
import path from 'path'

const read = (f: string) => readFileSync(path.join(process.cwd(), f), 'utf8')

jest.mock('@/components/ui/toast', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))

const lawn = resolveOrgProfile({ profile: { id: 'lawn_landscape', version: 1 } })

describe('first paint', () => {
  beforeEach(() => {
    resetOrgFeaturesCacheForTests()
    global.fetch = jest.fn(() => new Promise(() => {})) as never // the refresh never answers: we only check first paint
  })
  it('server pages pass the resolved profile / features: the first render uses them', () => {
    expect(renderHook(() => useOrgProfile(clientOrgProfile(lawn))).result.current.terms.productionBoard).toBe('Project board')
    expect(renderHook(() => useOrgFeatures(lawn.features)).result.current.canvassing).toBe(false)
  })
  it('the root layout knows the company from the address: every hook starts in its words, no roofing flash', () => {
    const OrgBootstrapProvider = require('@/components/OrgBootstrapProvider').default
    const wrapper = ({ children }: { children: React.ReactNode }) => <OrgBootstrapProvider value={{ profile: clientOrgProfile(lawn), features: lawn.features }}>{children}</OrgBootstrapProvider>
    expect(renderHook(() => useOrgProfile(), { wrapper }).result.current.terms.productionBoard).toBe('Project board')
    expect(renderHook(() => useOrgFeatures(), { wrapper }).result.current.canvassing).toBe(false)
    // a page's own server-resolved value still wins
    expect(renderHook(() => useOrgFeatures(DEFAULT_ORG_FEATURES), { wrapper }).result.current.canvassing).toBe(true)
    // signed out: words only, no switches (every feature on, as before)
    const signedOut = ({ children }: { children: React.ReactNode }) => <OrgBootstrapProvider value={{ profile: clientOrgProfile(lawn), features: null }}>{children}</OrgBootstrapProvider>
    expect(renderHook(() => useOrgFeatures(), { wrapper: signedOut }).result.current.canvassing).toBe(true)
    // unknown address (null): exactly as before
    const none = ({ children }: { children: React.ReactNode }) => <OrgBootstrapProvider value={null}>{children}</OrgBootstrapProvider>
    expect(renderHook(() => useOrgProfile(), { wrapper: none }).result.current.terms.jobBoard).toBe('Job Board')
  })
  it('nothing passed: roofing, every feature on (as before)', () => {
    expect(renderHook(() => useOrgProfile()).result.current.terms.jobBoard).toBe('Job Board')
    expect(renderHook(() => useOrgFeatures()).result.current.canvassing).toBe(true)
  })
  it('Nav cannot flash: before permissions arrive, every profile shows the same entries as roofing', () => {
    const flags = { isOpsOnly: false, canSeeOpsDashboard: false, canSeeJobBoard: false, canSeeInsideSales: false, projectsBarred: false, salesDocBarred: false, customerRecords: false, reports: false, isPayrollAdmin: false, earnsPay: false, payWeek: false }
    const pre = (p = resolveOrgProfile({})) =>
      visibleNav({ permsReady: false, role: null, fullAccess: false, permissionNames: new Set(), flags, features: DEFAULT_ORG_FEATURES, profile: clientOrgProfile(p) })
    for (const id of INDUSTRY_PROFILE_IDS) expect([id, pre(resolveOrgProfile({ profile: { id } }))]).toEqual([id, pre()])
    expect(read('components/Nav.tsx')).toMatch(/setOrgProfile\(profileFromEffectivePermissions\(data\)\)[\s\S]*setEffectivePermsReady\(true\)/)
  })
})

describe('OrgProfileCard (company side, read-only)', () => {
  const lawnCurrent = { id: 'lawn_landscape' as const, label: INDUSTRY_PROFILES.lawn_landscape.label, description: INDUSTRY_PROFILES.lawn_landscape.description }

  it('shows the business type and who sets it, with no control to change it', () => {
    const fetchSpy = jest.fn()
    global.fetch = fetchSpy as never
    const { container } = render(<OrgProfileCard current={lawnCurrent} />)
    expect(container.textContent).toContain(`Your business type: ${lawnCurrent.label} — ${lawnCurrent.description}`)
    expect(container.textContent).toContain(`Set by ${PRODUCT_NAME}. Contact support to change it.`)
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByLabelText('Switch to')).toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('an unknown stored profile is called out and points to support', () => {
    render(<OrgProfileCard current={{ ...INDUSTRY_PROFILES.roofing, id: 'roofing', unknownStoredId: 'pool_service' }} />)
    expect(screen.getByRole('status').textContent).toContain('pool_service')
    expect(screen.getByRole('status').textContent).toContain('Contact support')
  })

  it('the card takes no profile list and never posts anywhere (source check)', () => {
    const src = read('components/admin/OrgProfileCard.tsx')
    expect(src).not.toMatch(/fetch\(|'use client'|useState/)
    expect(src).not.toMatch(/ARX/)
    expect(src).toContain('PRODUCT_NAME')
  })

  it('the roofing company sees the same read-only card (nothing else about it changes)', () => {
    const { container } = render(<OrgProfileCard current={{ id: 'roofing', label: INDUSTRY_PROFILES.roofing.label, description: INDUSTRY_PROFILES.roofing.description }} />)
    expect(container.textContent).toContain(`Your business type: ${INDUSTRY_PROFILES.roofing.label}`)
  })
})
