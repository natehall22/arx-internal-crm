/**
 * A builder's Developments & lots card: each development row is ONE link to the board (only for a viewer who may open it) with the
 * shared AgreementLine under it and a separate chevron; each expanded lot has a Measure link (not for a made-up "Lot N" address).
 * A customer who is not a builder keeps the plain grouped list (no agreement line, no board link, no Measure).
 */
import { fireEvent, render } from '@testing-library/react'

import AgreementLine from '@/components/ops/AgreementLine'
import PropertiesCard from '@/components/customer-file/PropertiesCard'
import type { Property } from '@/lib/properties'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }) }))
jest.mock('@/lib/supabase/client', () => ({ createClientBrowser: () => ({}) }))

const lot = (n: number, over: Partial<Property> = {}): Property => ({
  id: `p${n}`, customer_id: 'c1', label: null, community: 'Wesley Park', lot: String(n), address_line1: `${n} Wesley Dr`, address_line2: null, city: null, state: null, zip: null,
  address_text: `${n} Wesley Dr`, lat: null, lng: null, notes: null, access_notes: null, active: true, source: 'manual', custom_fields: {}, created_at: '', updated_at: '', ...over,
})
const tools = (over: Record<string, unknown> = {}) => ({ developments: ['Wesley Park'], trades: [], canCreateJobs: true, agreements: {}, canSendAgreement: true, canOpenBoard: true, ...over }) as never

const draw = (props: Partial<React.ComponentProps<typeof PropertiesCard>> = {}) =>
  render(<PropertiesCard customerId="c1" initial={[lot(1), lot(2, { address_text: 'Lot 2, Wesley Park', address_line1: 'Lot 2, Wesley Park' })]} ready canEdit accessNotes={false} propertyFields={[]} builder canMeasure lots={tools()} {...props} />)

describe('builder development row', () => {
  it('the title is a link to that development’s board, with the agreement line and Send under it, and a separate chevron', () => {
    const { getByTestId, getByRole } = draw()
    const link = getByTestId('development-board-link')
    expect(link.getAttribute('href')).toBe('/ops/developments?customer=c1&development=Wesley%20Park')
    expect(link.textContent).toContain('Wesley Park · 2 lots')
    expect(getByTestId('agreement-status').textContent).toBe('No signed agreement')
    expect(getByTestId('send-agreement').getAttribute('href')).toBe('/signing/new?customerId=c1&development=Wesley%20Park')
    const chevron = getByRole('button', { name: 'Show lots' })
    expect(chevron.getAttribute('aria-expanded')).toBe('false')
    expect(link.contains(chevron)).toBe(false)
    expect(link.querySelector('a, button')).toBeNull() // no nested interactive elements
    expect(link.contains(getByTestId('send-agreement'))).toBe(false)
    fireEvent.click(chevron)
    expect(getByRole('button', { name: 'Hide lots' }).getAttribute('aria-expanded')).toBe('true')
  })
  it('a viewer who cannot open the board gets a plain-text title (no link)', () => {
    const { queryByTestId, getByTestId } = draw({ lots: tools({ canOpenBoard: false }) })
    expect(queryByTestId('development-board-link')).toBeNull()
    expect(getByTestId('development-title').tagName).toBe('P')
    expect(getByTestId('development-title').textContent).toContain('Wesley Park · 2 lots')
  })
  it('Send shows only when the viewer may send forms and the agreement is not sent', () => {
    const noSend = draw({ lots: tools({ canSendAgreement: false }) })
    expect(noSend.queryByTestId('send-agreement')).toBeNull()
    noSend.unmount()
    const signed = { 'wesley park': { state: 'signed', signedYmd: '2026-12-04', requestId: 'r' } }
    const r = draw({ lots: tools({ agreements: signed }) })
    expect(r.getByTestId('agreement-status').textContent).toBe('Agreement signed Dec 4')
    expect(r.queryByTestId('send-agreement')).toBeNull()
  })
  it('a lot gets a Measure link; a made-up "Lot N, Development" address asks for the address instead', () => {
    const { getByRole, getAllByTestId, getByTestId } = draw()
    fireEvent.click(getByRole('button', { name: 'Show lots' }))
    const measure = getAllByTestId('lot-measure')
    expect(measure).toHaveLength(1)
    expect(measure[0].getAttribute('href')).toBe('/tools/area-measure?customer_id=c1&property_id=p1')
    expect(getByTestId('measure-needs-address').textContent).toBe('Add the address to measure')
  })
  it('no Measure for a viewer who may not measure', () => {
    const { getByRole, queryByTestId } = draw({ canMeasure: false })
    fireEvent.click(getByRole('button', { name: 'Show lots' }))
    expect(queryByTestId('lot-measure')).toBeNull()
    expect(queryByTestId('measure-needs-address')).toBeNull()
  })
  it('the card header carries the chip and the active-lot line, and ONE Add lots (none when the page header has it)', () => {
    const r = draw({ builderChip: 'Builder', initial: [lot(1), lot(2, { active: false })] })
    expect(r.getByTestId('category-chip').textContent).toBe('Builder')
    expect(r.getByTestId('builder-progress').textContent).toBe('1 lot in 1 development, 1 no longer serviced')
    expect(r.getAllByRole('button', { name: 'Add lots' })).toHaveLength(1)
    r.unmount()
    expect(draw({ hideAddLots: true }).queryByRole('button', { name: 'Add lots' })).toBeNull()
  })
})

describe('a customer who is not a builder keeps the plain grouped list', () => {
  it('has no agreement line, board link, chevron or Measure link', () => {
    const { container, getByRole, queryByTestId } = draw({ builder: false, lots: tools() })
    expect(container.querySelector('[data-testid=agreement-line]')).toBeNull()
    expect(queryByTestId('development-board-link')).toBeNull()
    expect(queryByTestId('send-agreement')).toBeNull()
    expect(container.querySelector('a[href^="/ops/developments"]')).toBeNull()
    fireEvent.click(getByRole('button', { name: 'Show lots' }))
    expect(queryByTestId('lot-measure')).toBeNull()
    expect(queryByTestId('development-toggle')).toBeNull()
  })
})

describe('builder card details', () => {
  it('Send names its development; a measured lot has a line that reopens it; a new Measure keeps the deal', () => {
    const r = draw({ opportunityId: 'd9', measured: { p1: { id: 'm1', text: 'Measured 4,210 sq ft · Dec 9' } } })
    expect(r.getByTestId('send-agreement').getAttribute('aria-label')).toBe('Send Wesley Park agreement')
    fireEvent.click(r.getByRole('button', { name: 'Show lots' }))
    const line = r.getByTestId('lot-measured')
    expect(line.textContent).toBe('Measured 4,210 sq ft · Dec 9')
    expect(line.getAttribute('href')).toBe('/tools/area-measure?customer_id=c1&property_id=p1&opportunity_id=d9&from=m1')
    expect(r.getAllByTestId('lot-measure')[0].getAttribute('href')).toBe('/tools/area-measure?customer_id=c1&property_id=p1&opportunity_id=d9')
  })
  it('the row count is active lots only', () => {
    const r = draw({ initial: [lot(1), lot(2, { active: false })] })
    expect(r.getByTestId('development-board-link').textContent).toContain('Wesley Park · 1 lot')
  })
  it('the no-deal page keeps its chip and line when the card would otherwise be hidden (read-only viewer, not ready, nothing to list)', () => {
    const r = draw({ builderChip: 'Builder', canEdit: false, ready: false, initial: [], lots: null })
    expect(r.getByTestId('category-chip').textContent).toBe('Builder')
    expect(r.getByTestId('builder-progress').textContent).toBe('No lots yet.')
    r.unmount()
    const plain = draw({ builder: false, canEdit: false, ready: false, initial: [], lots: null })
    expect(plain.container.innerHTML).toBe('')
  })
  it('no empty header wrapper when the page header carries Add lots', () => {
    const r = draw({ hideAddLots: true })
    expect(r.container.querySelector('#properties > div:first-child > div.flex-wrap')).toBeNull()
  })
})

describe('+ Add property', () => {
  it('a builder has no + Add property button (Add lots covers it)', () => {
    const r = draw()
    expect(r.queryByRole('button', { name: '+ Add property' })).toBeNull()
    expect(r.getByRole('button', { name: 'Add lots' })).toBeTruthy()
  })
  it('a regular customer with property tools still has it', () => {
    const r = draw({ builder: false })
    expect(r.getByRole('button', { name: '+ Add property' })).toBeTruthy()
  })
})

describe('AgreementLine', () => {
  it('says the same three things everywhere', () => {
    const t = (s: Parameters<typeof AgreementLine>[0]['status']) => { const r = render(<AgreementLine status={s} />); const out = r.getByTestId('agreement-status').textContent; r.unmount(); return out }
    expect(t({ state: 'signed', signedYmd: '2026-12-04', requestId: 'r' })).toBe('Agreement signed Dec 4')
    expect(t({ state: 'sent', signedYmd: null, requestId: 'r' })).toBe('Sent, waiting')
    expect(t({ state: 'needed', signedYmd: null, requestId: null })).toBe('No signed agreement')
  })
})
