/** @jest-environment jsdom */
// The rep profile sheet is the kit Dialog (bottom sheet on a phone, centered modal on desktop): Esc closes, it has a Close
// button, it uses the company's appointment word, and a company without door knocking never sees the Doors tile.
import { render, screen, fireEvent, cleanup } from '@testing-library/react'

import { RepProfileModal, SisuProfileContext } from '@/app/sisu/IncentivesClient'
import { clientOrgProfile, resolveOrgProfile } from '@/lib/org-profile'

const mockFeatures = { canvassing: true }
jest.mock('@/hooks/useOrgFeatures', () => ({
  useOrgProfile: jest.fn(),
  useOrgFeatures: () => mockFeatures,
  useOrgTimeZone: () => 'America/New_York',
}))

const roof = clientOrgProfile(resolveOrgProfile({}))
const lawn = clientOrgProfile(resolveOrgProfile({ profile: { id: 'lawn_landscape', version: 7 } }))
const entry = { user_id: 'u9', full_name: 'Jordan Rivera', role: 'canvasser', primary_metric: 4, doors_knocked: 120, rank: 1, badge_count: 0 }

beforeEach(() => {
  mockFeatures.canvassing = true
  global.fetch = jest.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ badges: [] }) })) as never
})
afterEach(cleanup)

const draw = (p: typeof lawn | null, onClose = () => undefined) =>
  render(<SisuProfileContext.Provider value={p}><RepProfileModal entry={entry as never} onClose={onClose} /></SisuProfileContext.Provider>)

describe('Sisu rep profile sheet', () => {
  it('uses the profile word for the primary tile', () => {
    draw(lawn)
    expect(document.body.textContent).toContain('Estimate visits')
    expect(document.body.textContent).not.toMatch(/inspection/i)
    cleanup()
    draw(roof)
    expect(document.body.textContent).toContain('Inspections')
    cleanup()
    draw(null)
    expect(document.body.textContent).toContain('Inspections')
  })
  it('shows Doors only when the company has door knocking', () => {
    draw(roof)
    expect(screen.getByText('Doors')).toBeTruthy()
    cleanup()
    mockFeatures.canvassing = false
    draw(roof)
    expect(screen.queryByText('Doors')).toBeNull()
  })
  it('has a Close button and closes on Escape', () => {
    const onClose = jest.fn()
    draw(roof, onClose)
    expect(screen.getByRole('button', { name: /close/i })).toBeTruthy()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })
})
