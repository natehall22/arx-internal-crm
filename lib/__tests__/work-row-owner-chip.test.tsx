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
  it('shows a dash under the title when nobody owns it', () => {
    const html = renderToStaticMarkup(<WorkRow job={{ ...(job as object), owner_user_id: null } as never} group="scheduled" ctx={ctx(null, [])} />)
    expect(html).toContain('>Owner</span>')
    expect(html).toContain('aria-label="No owner"')
    expect(html).toContain('>—</span>')
  })
})

describe('development card', () => {
  it('is one collapsed row by default', () => {
    const html = renderToStaticMarkup(<DevelopmentGroupCard name="Cherry Oaks" builder="Testing Tester" customerId={null} jobs={[job]} renderJob={() => null} />)
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('Open development')
    expect(html).not.toContain('Show lots')
  })
})
