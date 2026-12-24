/** @jest-environment node */
import { renderToStaticMarkup } from 'react-dom/server'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
  usePathname: () => '/ops',
  useSearchParams: () => new URLSearchParams(),
}))

import DevelopmentGroupCard from '@/components/ops/DevelopmentGroupCard'
import { WorkRow } from '@/components/ops/WorkList'
import { HARNESS_OPS_JOBS } from '@/e2e/fixtures'

const job = HARNESS_OPS_JOBS[0] as never
const ctx = (defaultOwnerId: string | null, people: Array<{ id: string; name: string }>) =>
  ({ owners: { people, defaultOwnerId, canEdit: false, onChange: () => {} }, clock: {}, targets: {}, scheduleHref: '/ops/schedule', onSchedule: () => {}, onResume: () => {} }) as never

describe('owner chip', () => {
  it('titles the initials with "Owner" and names the person for assistive tech', () => {
    const html = renderToStaticMarkup(<WorkRow job={{ ...(job as object), owner_user_id: 'u1' } as never} group="scheduled" ctx={ctx(null, [{ id: 'u1', name: 'Tester Man' }])} />)
    expect(html).toContain('>Owner</span>')
    expect(html).toContain('aria-label="Owner: Tester Man"')
    expect(html).toContain('>TM</span>')
  })
  it('says "No owner" in words when nobody owns it', () => {
    const html = renderToStaticMarkup(<WorkRow job={{ ...(job as object), owner_user_id: null } as never} group="scheduled" ctx={ctx(null, [])} />)
    expect(html).not.toContain('>Owner</span>')
    expect(html).toContain('aria-label="No owner"')
    expect(html).toContain('>No owner</span>')
  })
})

describe('development card', () => {
  const calm = { ...(job as object), priority: 'normal', scheduled_date: null, catch_up: null } as never
  it('is one collapsed row by default', () => {
    const html = renderToStaticMarkup(<DevelopmentGroupCard name="Cherry Oaks" builder="Testing Tester" customerId={null} jobs={[calm]} renderJob={() => null} />)
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('Open development')
    expect(html).not.toContain('Show lots')
  })
  it('opens by itself while a filter is on, and keeps flags on the collapsed face', () => {
    const html = renderToStaticMarkup(<DevelopmentGroupCard name="Cherry Oaks" builder={null} customerId={null} jobs={[calm]} renderJob={() => null} forceOpen />)
    expect(html).toContain('aria-expanded="true"')
    const urgent = renderToStaticMarkup(<DevelopmentGroupCard name="Cherry Oaks" builder={null} customerId={null} jobs={[{ ...(calm as object), priority: 'urgent' } as never]} renderJob={() => null} />)
    expect(urgent).toContain('1 urgent')
  })
})
