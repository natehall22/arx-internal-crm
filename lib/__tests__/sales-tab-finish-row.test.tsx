/** The non-roofing Sales tab: the Needs you row "signed contract waiting" (spot contract:<deal>) must have something to land on. */
import { render, screen } from '@testing-library/react'

import SalesTab from '@/components/customer-file/SalesTab'
import { loadFile } from '@/lib/customer-file/load'
import { fixSpot, ROW_TARGETS } from '@/lib/needs-target'

jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }) }))
jest.mock('@/lib/customer-file/load', () => ({ loadFile: jest.fn() }))
jest.mock('@/lib/auth', () => ({ requireAuth: async () => ({ profile: { id: 'u', role: 'owner' }, authUser: { id: 'u' } }) }))
jest.mock('@/lib/supabase/service', () => {
  const chain = (table: string): unknown => new Proxy({}, {
    get: (_, key) => {
      if (key === 'then') return (done: (v: unknown) => void) => done({ data: [], error: null, count: 0 })
      if (key === 'maybeSingle' || key === 'single') return async () => ({ data: table === 'opportunities' ? { id: 'd1', status: 'open' } : null, error: null })
      return () => chain(table)
    },
  })
  return { createServiceClient: () => ({ from: chain }) }
})
jest.mock('@/lib/org-features-server', () => ({ getOrgFeatures: async () => ({}) }))
jest.mock('@/lib/org-profile', () => ({ loadOrgProfile: async () => ({}), pageHidden: () => true, t: (_: unknown, w: string) => w, outcomeLabel: () => '' }))
jest.mock('@/lib/signing/access', () => ({ maySendForms: async () => false }))
jest.mock('@/lib/signing/sale-flow', () => ({ loadHasSaleFlow: async () => false }))
jest.mock('@/lib/signing/agreement-form-db', () => ({ loadAgreementForms: async () => [] }))
jest.mock('@/lib/contracts/agreement-names', () => ({ withAgreementNames: async (_: unknown, __: unknown, rows: unknown[]) => rows }))
jest.mock('@/lib/customer-file/visit', () => ({ loadInspectionCompleted: async () => false }))
jest.mock('@/lib/scheduling-create-permission', () => ({ userHasSchedulingCreate: async () => false }))
jest.mock('@/lib/referral-partners', () => ({ assignedToLabel: () => '', canSetReferredBy: () => false, getPartnerAccess: async () => null }))
jest.mock('@/components/ContractUpload', () => ({ __esModule: true, default: () => <p>finish row</p> }))
jest.mock('@/components/reminders/RemindButton', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/contracts/ContractListItem', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/signing/AgreementFormLine', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/opportunities/DealInspectionActions', () => ({ __esModule: true, default: () => null }))

const ctx = (upload: unknown) => ({ viewer: { orgId: 'o' }, upload, job: null, tabs: ['overview', 'sales'], customer: { name: 'Pat', phone: null, address_text: null }, deal: { lead_id: null } })
const draw = async (upload: unknown) => {
  ;(loadFile as jest.Mock).mockResolvedValue(ctx(upload))
  return render(await SalesTab({ customerId: 'c1', dealId: 'd1' }))
}

it('wraps the finish row in the spot the Needs you row points at', async () => {
  const target = ROW_TARGETS['contracts-to-finish']
  const at = target.kind === 'spot' ? target.to({ id: 'd1', href: '/opportunities/d1' }).at[0] : ''
  expect(at).toBe(fixSpot('contract:d1'))
  const { container } = await draw({ unfinished: false, waitingFile: 'signed.pdf', mayFinish: true })
  expect(container.querySelector(`[data-fix~="${at}"]`)).toContainElement(screen.getByText('finish row'))
})
it('draws neither for someone who may not finish it', async () => {
  const { container } = await draw({ unfinished: true, waitingFile: null, mayFinish: false })
  expect(screen.queryByText('finish row')).not.toBeInTheDocument()
  expect(container.querySelector('[data-fix]')).toBeNull()
})
