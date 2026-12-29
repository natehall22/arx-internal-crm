/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import SupportPlans from '@/app/support/SupportPlans'
import { INDUSTRY_PROFILES } from '@/lib/industry-profiles'
import { planProfileSwitch } from '@/lib/org-profile-server'
import { DEFAULT_ORG_TRADES } from '@/lib/org-trades'
import { resolveOrgEntitlements } from '@/lib/org-features'

const all = resolveOrgEntitlements(null)
const companies = [
  { orgId: 'o1', name: 'Summit Lawn Care', profileId: 'lawn_landscape' as const, profileLabel: INDUSTRY_PROFILES.lawn_landscape.label, entitlements: all, switches: {}, unrestricted: true, aiTraining: true },
  { orgId: 'o2', name: 'Other Co', profileId: 'roofing' as const, profileLabel: INDUSTRY_PROFILES.roofing.label, entitlements: all, switches: {}, unrestricted: true, aiTraining: true },
]

describe('/support → Plans → Business type', () => {
  it('previews for the chosen company, then posts that company, that profile and the shown reset flag', async () => {
    const posts: unknown[] = []
    const gets: string[] = []
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)))
        return { ok: true, json: async () => ({ ok: true }) }
      }
      gets.push(url)
      const to = new URL(url, 'http://x').searchParams.get('to') as 'home_builder'
      return { ok: true, json: async () => ({ plan: planProfileSwitch({ features: {} }, [...DEFAULT_ORG_TRADES], to), fingerprint: 'fp1' }) }
    }) as never
    render(<SupportPlans companies={companies} />)
    fireEvent.change(screen.getByLabelText('Switch to'), { target: { value: 'home_builder' } })
    await waitFor(() => screen.getByText('What changes with Home builder'))
    expect(gets[0]).toContain('orgId=o1')
    fireEvent.click(screen.getByRole('button', { name: 'Switch Summit Lawn Care to Home builder' }))
    await waitFor(() => expect(posts).toEqual([{ orgId: 'o1', profile: 'home_builder', resetFeatures: false, fingerprint: 'fp1' }]))
    await waitFor(() => screen.getByText('Summit Lawn Care is now Home builder.'))
    expect(screen.getByText('Home builder', { selector: 'span' })).toBeTruthy()
  })

  it('shows a refusal from the server and keeps the old profile', async () => {
    global.fetch = jest.fn(async (_u: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? { ok: false, json: async () => ({ error: 'Could not log the change, so nothing was changed' }) }
        : { ok: true, json: async () => ({ plan: planProfileSwitch({ features: {} }, [...DEFAULT_ORG_TRADES], 'home_builder'), fingerprint: 'fp1' }) }
    ) as never
    render(<SupportPlans companies={companies} />)
    fireEvent.change(screen.getByLabelText('Switch to'), { target: { value: 'home_builder' } })
    await waitFor(() => screen.getByText('What changes with Home builder'))
    fireEvent.click(screen.getByRole('button', { name: /Switch Summit Lawn Care/ }))
    await waitFor(() => screen.getByText('Could not log the change, so nothing was changed'))
    expect(screen.queryByText(/is now Home builder/)).toBeNull()
  })
})

describe('/support → Plans → The Gopher (AI improvement use)', () => {
  it('shows On by default and PATCHes aiTraining for the chosen company', async () => {
    const bodies: unknown[] = []
    global.fetch = jest.fn(async (_u: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return { ok: true, json: async () => ({ ok: true, aiTraining: false }) }
    }) as never
    render(<SupportPlans companies={companies} />)
    expect(screen.getByText('· On')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Turn off AI improvement use for Summit Lawn Care' }))
    await waitFor(() => screen.getByText('· Off'))
    expect(bodies).toEqual([{ orgId: 'o1', aiTraining: false }])
  })
})
