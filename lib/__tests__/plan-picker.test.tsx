/** Support → Plans: picking a plan shows what it changes first, and saves exactly what was shown (app/support/PlanPicker.tsx). */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import PlanPicker from '@/app/support/PlanPicker'
import { ORG_FEATURE_KEYS, resolveOrgEntitlements } from '@/lib/org-features'
import { planChanges } from '@/lib/plan-presets'

const ALL = Object.fromEntries(ORG_FEATURE_KEYS.map((k) => [k, true]))

describe('Support → Plans picker', () => {
  const entitlements = resolveOrgEntitlements({ ...ALL, reminders: false })
  const props = { orgId: 'o1', companyName: 'Acme Lawn', profileId: 'lawn_landscape' as const, entitlements, switches: {}, unrestricted: false }
  it('shows what turns on and off before anything is saved, then sends exactly that', async () => {
    const saved = jest.fn()
    const fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({ entitlements }) }))
    global.fetch = fetchMock as never
    render(<PlanPicker {...props} onSaved={saved} />)
    fireEvent.click(screen.getByRole('button', { name: 'Essentials' }))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByText('Added to the plan').parentElement).toHaveTextContent('Reminders')
    expect(screen.getByText('Taken out of the plan').parentElement).toHaveTextContent('Payroll & commissions')
    expect(screen.getByText(/approve and pay the open pay week first/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save this plan' }))
    await waitFor(() => expect(saved).toHaveBeenCalled())
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body)
    expect(body).toEqual({ orgId: 'o1', plan: 'essentials', doorToDoor: true, preview: { ...planChanges(entitlements, { plan: 'essentials', doorToDoor: true }, 'lawn_landscape'), keptOff: [] } })
  })
  it('a refused save says why and shows the plan as it is now', async () => {
    global.fetch = jest.fn(async () => ({ ok: false, json: async () => ({ error: 'This company’s plan changed since you opened it. Check the list again.', entitlements }) })) as never
    const saved = jest.fn()
    render(<PlanPicker {...props} onSaved={saved} />)
    fireEvent.click(screen.getByRole('button', { name: 'Growth' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save this plan' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('changed since you opened it')
    expect(saved).toHaveBeenCalledWith(entitlements, {})
  })
  it('Growth for a builder without the tools: the preview names what is set to off, sends it, and shows the switches as saved', async () => {
    const before = resolveOrgEntitlements({ quoteApproval: true })
    const fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({ entitlements: resolveOrgEntitlements(ALL), switches: { projectTools: false } }) }))
    global.fetch = fetchMock as never
    const saved = jest.fn()
    render(<PlanPicker {...props} profileId="home_builder" entitlements={before} onSaved={saved} />)
    fireEvent.click(screen.getByRole('button', { name: 'Growth' }))
    const off = screen.getByText('Set to off in the company’s Settings (the owner can turn it on)').parentElement
    for (const word of ['Project tools', 'Funding plan', 'Supplier bills']) expect(off).toHaveTextContent(word)
    fireEvent.click(screen.getByRole('button', { name: 'Save this plan' }))
    await waitFor(() => expect(saved).toHaveBeenCalledWith(expect.anything(), { projectTools: false }))
    expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body).preview.keptOff.sort()).toEqual(['fundingPlan', 'projectTools', 'tradeBills'])
  })
  it('taking the tools away warns only a company that has them on, and says the owner must turn them on again later', () => {
    const { unmount } = render(<PlanPicker {...props} switches={{}} onSaved={jest.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Essentials' }))
    expect(screen.queryByText(/daily log disappear/)).toBeNull()
    expect(screen.getByText(/approve and pay the open pay week first/)).toBeInTheDocument()
    unmount()
    render(<PlanPicker {...props} switches={{ projectTools: true }} onSaved={jest.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Essentials' }))
    expect(screen.getByText(/daily log disappear.*owner has to turn it on again in Settings/)).toBeInTheDocument()
    expect(screen.queryByText(/recorded payments disappear/)).toBeNull()
  })
})
