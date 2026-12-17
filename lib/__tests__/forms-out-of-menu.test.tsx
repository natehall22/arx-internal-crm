/**
 * "Forms out of the menu" (Nathan, 2026-12-16): no menu entry for anyone; saved forms in Settings -> Forms for template managers only;
 * Today's "Waiting for a signature" queue for contracts roles only; sending returns to the customer (or Today).
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import WaitingForSignatureCard from '@/components/signing/WaitingForSignatureCard'
import { visibleNav, type NavContext } from '@/lib/nav-config'
import { SETTINGS_GROUPS, visibleSettingsGroups } from '@/lib/settings-registry'
import { loadWaitingForSignature } from '@/lib/signing/waiting'

const push = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: jest.fn() }) }))
jest.mock('@/components/signing/FieldEditor', () => ({ __esModule: true, default: () => null }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: jest.fn() }))
jest.mock('@/lib/effective-permissions', () => ({
  resolveEffectivePermissionNames: jest.fn(),
  effectiveHasPermission: (r: { fullAccess: boolean; permissionNames: Set<string> }, p: string) => r.fullAccess || r.permissionNames.has(p),
}))
jest.mock('@/lib/signing/settings-server', () => ({ loadSigningSettings: jest.fn() }))
jest.mock('@/lib/signing/requests/list', () => ({ listSigningRequests: jest.fn() }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: jest.fn(async () => 'America/New_York') }))
jest.mock('@/lib/supabase/org-db', () => ({ orgDb: () => ({ from: () => ({ select: () => ({ in: async () => ({ data: [{ id: 'c1', name: 'Pat Lee' }] }) }) }) }) }))

import SendDocumentFlow from '@/components/signing/SendDocumentFlow'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { mayManageSavedForms } from '@/lib/signing/access'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { listSigningRequests } from '@/lib/signing/requests/list'
import { loadSigningSettings } from '@/lib/signing/settings-server'

const flags = { isOpsOnly: false, canSeeOpsDashboard: true, canSeeJobBoard: true, canSeeInsideSales: true, projectsBarred: false, salesDocBarred: false, customerRecords: true, reports: true, isPayrollAdmin: true, earnsPay: false, payWeek: true }
const navCtx = (o: Partial<NavContext>): NavContext => ({ permsReady: true, role: 'admin', fullAccess: false, permissionNames: new Set(), ...o, flags: { ...flags, ...(o.flags ?? {}) } })

describe('menu', () => {
  it('Forms is not in the menu for anyone, not even full access with every contracts permission', () => {
    for (const c of [navCtx({ fullAccess: true }), navCtx({ permissionNames: new Set(['contracts:send', 'contracts:view', 'teams:manage', 'customers:view']) }), navCtx({ role: 'sales_rep', permissionNames: new Set(['contracts:send']) })]) {
      const leaves = visibleNav(c).sections.flatMap((s) => s.children)
      expect(leaves.some((l) => l.href === '/signing' || l.label === 'Forms')).toBe(false)
    }
  })
})

describe('Settings -> Forms', () => {
  const base = { canCost: true, canPayroll: true, canSuperuser: true, canWorkAreas: true, canOwner: true, canSuperAdmin: true }
  const hrefs = (f: Parameters<typeof visibleSettingsGroups>[0]) => visibleSettingsGroups(f).flatMap((g) => g.items.map((i) => i.href))
  it('shows only to people who may manage templates', () => {
    expect(hrefs({ ...base, canFormTemplates: true })).toContain('/signing#templates')
    expect(hrefs({ ...base, canFormTemplates: false })).not.toContain('/signing#templates')
    expect(hrefs(base)).not.toContain('/signing#templates')
  })
  it('is the existing saved-forms list, not a second tool', () => {
    expect(SETTINGS_GROUPS.flatMap((g) => g.items).find((i) => i.title === 'Forms')?.access).toBe('formTemplates')
  })
})

describe("Today's Waiting for a signature queue", () => {
  const profile = { id: 'u1', org_id: 'o1', role: 'sales_rep', custom_role_id: null }
  const NOW = Date.parse('2026-12-16T15:00:00Z')
  const rows = [
    { id: 'r1', title: 'Photo release', status: 'pending', customer_id: 'c1', created_at: '2026-12-14T15:00:00Z', expires_at: '2027-01-14T15:00:00Z', signers: [{ name: 'Pat Lee' }] },
    { id: 'r2', title: 'Old', status: 'pending', customer_id: 'c1', created_at: '2026-10-01T15:00:00Z', expires_at: '2026-11-01T15:00:00Z', signers: [] },
    { id: 'r3', title: 'Done', status: 'completed', customer_id: 'c1', created_at: '2026-12-01T15:00:00Z', expires_at: null, signers: [] },
  ]
  const perms = (names: string[], fullAccess = false) => (resolveEffectivePermissionNames as jest.Mock).mockResolvedValue({ fullAccess, permissionNames: new Set(names) })
  beforeEach(() => {
    jest.clearAllMocks()
    ;(resolveSalesDocAccessBarred as jest.Mock).mockResolvedValue(false)
    ;(listSigningRequests as jest.Mock).mockResolvedValue({ ok: true, limit: 100, requests: rows })
  })
  it('lists forms still waiting (filtered inside the one loader, before its cap), with customer, form and sent date, opening the form status', async () => {
    perms(['contracts:view'])
    ;(listSigningRequests as jest.Mock).mockResolvedValue({ ok: true, limit: 100, requests: [rows[0]] })
    const r = await loadWaitingForSignature({} as never, profile, undefined, NOW)
    expect(r).toEqual({ total: 1, mayOpenForms: true, maySend: false, items: [{ id: 'r1', customer: 'Pat Lee', form: 'Photo release', sentOn: 'Dec 14', href: '/signing?open=r1' }] })
    expect(listSigningRequests).toHaveBeenCalledWith(expect.anything(), { orgId: 'o1', userId: 'u1', seeAll: true, waitingOnly: true, now: NOW })
  })
  it('a sender without contracts:view reads only their own', async () => {
    perms(['contracts:send'])
    await loadWaitingForSignature({} as never, profile, undefined, NOW)
    expect(listSigningRequests).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ seeAll: false }))
  })
  it('nothing for a field role, nor without a contracts permission, and nothing is even read', async () => {
    ;(resolveSalesDocAccessBarred as jest.Mock).mockResolvedValue(true)
    perms(['contracts:view', 'contracts:send'], true)
    expect((await loadWaitingForSignature({} as never, { ...profile, role: 'setter' }, undefined, NOW)).items).toEqual([])
    ;(resolveSalesDocAccessBarred as jest.Mock).mockResolvedValue(false)
    perms(['customers:view'])
    expect((await loadWaitingForSignature({} as never, profile, undefined, NOW)).items).toEqual([])
    expect(listSigningRequests).not.toHaveBeenCalled()
  })
  it('nothing waiting: no rows, but people who may open Forms are told so (slim link); nobody else', async () => {
    perms(['contracts:send'])
    ;(listSigningRequests as jest.Mock).mockResolvedValue({ ok: true, limit: 100, requests: [] })
    ;(loadSigningSettings as jest.Mock).mockResolvedValue({ customDocuments: true })
    expect(await loadWaitingForSignature({} as never, profile, undefined, NOW)).toEqual({ items: [], total: 0, mayOpenForms: true, maySend: true })
    // The company switched sending its own documents off: they may open Forms but not send.
    ;(loadSigningSettings as jest.Mock).mockResolvedValue({ customDocuments: false })
    expect((await loadWaitingForSignature({} as never, profile, undefined, NOW)).maySend).toBe(false)
    // contracts:view only (cannot send).
    ;(loadSigningSettings as jest.Mock).mockResolvedValue({ customDocuments: true })
    perms(['contracts:view'])
    expect(await loadWaitingForSignature({} as never, profile, undefined, NOW)).toMatchObject({ mayOpenForms: true, maySend: false })
    perms(['customers:view'])
    expect((await loadWaitingForSignature({} as never, profile, undefined, NOW)).mayOpenForms).toBe(false)
  })
  it('a failed read shows nothing', async () => {
    perms(['contracts:view'])
    ;(listSigningRequests as jest.Mock).mockResolvedValue({ ok: false })
    expect((await loadWaitingForSignature({} as never, profile, undefined, NOW)).total).toBe(0)
  })
  it('the card is hidden when empty and shows rows when not', () => {
    const { container, rerender } = render(<WaitingForSignatureCard items={[]} total={0} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<WaitingForSignatureCard items={[]} total={0} mayOpenForms />)
    expect(screen.getByRole('link', { name: 'Forms' }).getAttribute('href')).toBe('/signing')
    expect(screen.getByRole('link', { name: 'Forms' }).textContent).toBe('Forms: see what was sent')
    rerender(<WaitingForSignatureCard items={[]} total={0} mayOpenForms maySend />)
    expect(screen.getByRole('link', { name: 'Forms' }).textContent).toBe('Forms: send one or see what was sent')
    rerender(<WaitingForSignatureCard items={[]} total={0} />)
    rerender(<WaitingForSignatureCard items={[{ id: 'r1', customer: 'Pat Lee', form: 'Photo release', sentOn: 'Dec 14', href: '/signing?open=r1' }]} total={1} />)
    expect(screen.getByText('Pat Lee')).toBeTruthy()
    expect(screen.getByRole('link', { name: /Pat Lee/ }).getAttribute('href')).toBe('/signing?open=r1')
    expect(screen.getByRole('link', { name: 'See all forms' }).getAttribute('href')).toBe('/signing')
    rerender(<WaitingForSignatureCard items={[{ id: 'r1', customer: 'Pat Lee', form: 'Photo release', sentOn: 'Dec 14', href: '/signing?open=r1' }]} total={5} />)
    expect(screen.getByRole('link', { name: 'See all 5' }).getAttribute('href')).toBe('/signing?show=waiting')
  })
})

describe('mayManageSavedForms (Settings -> Forms is never a dead end)', () => {
  const u = { id: 'u1', role: 'admin', custom_role_id: null }
  const as = (names: string[], barred = false) => {
    ;(resolveSalesDocAccessBarred as jest.Mock).mockResolvedValue(barred)
    ;(resolveEffectivePermissionNames as jest.Mock).mockResolvedValue({ fullAccess: false, permissionNames: new Set(names) })
  }
  it('needs teams:manage AND contracts:send, and not barred', async () => {
    as(['teams:manage', 'contracts:send'])
    expect(await mayManageSavedForms({} as never, u)).toBe(true)
    as(['teams:manage'])
    expect(await mayManageSavedForms({} as never, u)).toBe(false)
    as(['contracts:send'])
    expect(await mayManageSavedForms({} as never, u)).toBe(false)
    as(['teams:manage', 'contracts:send'], true)
    expect(await mayManageSavedForms({} as never, u)).toBe(false)
  })
})

describe('SendDocumentFlow after sending', () => {
  const tpl = { id: 't1', name: 'Photo release', page_count: 1, roles: [{ key: 'customer', label: 'Customer', order: 0 }] }
  beforeEach(() => {
    push.mockClear()
    global.fetch = jest.fn(async (url: string, init?: { method?: string }) => {
      const json = (b: unknown, ok = true) => ({ ok, json: async () => b }) as Response
      if (url === '/api/signing/templates') return json({ canManage: false, templates: [tpl] })
      if (url === '/api/signing/templates/t1') return json({ fields: [] })
      if (url === '/api/signing/requests' && init?.method === 'POST') return json({ ok: true })
      return json({}, false)
    }) as never
  })
  const sendFrom = async (prefill: Record<string, string>) => {
    render(<SendDocumentFlow mode="send" prefill={{ templateId: 't1', name: 'Pat Lee', email: 'pat@example.com', ...prefill }} />)
    const btn = await screen.findByRole('button', { name: 'Send form' })
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(btn)
    await waitFor(() => expect(push).toHaveBeenCalled())
  }
  it('returns to the customer file it came from', async () => {
    await sendFrom({ customerId: 'cust-9' })
    expect(push).toHaveBeenCalledWith('/customers/cust-9')
  })
  it('returns to Today when there is no customer', async () => {
    await sendFrom({})
    expect(push).toHaveBeenCalledWith('/today')
  })
})
