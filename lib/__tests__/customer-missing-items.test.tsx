/**
 * Signing and approval pages: the button never looks dead. A tap with something missing goes to the first missing item, outlines
 * it, says what is needed beside it (announced), and sends nothing. What is required and what is sent are unchanged.
 */
import { act, fireEvent, render, screen } from '@testing-library/react'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }))
jest.mock('@/components/contracts/SignaturePad', () => ({ __esModule: true, default: ({ onChange }: { onChange: (v: string) => void }) => <button type="button" onClick={() => onChange('data:image/png;base64,AAAA')}>draw</button> }))
jest.mock('@/components/signing/PdfPages', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/signing/useSigningBeacon', () => ({ useSigningBeacon: () => {} }))

import ChangeOrderForm from '@/app/change-orders/sign/[token]/CustomerSigningForm'
import ContractForm from '@/app/contracts/sign/[token]/CustomerSigningForm'
import QuoteClient from '@/components/quotes/QuoteClient'
import SignerFlow from '@/components/signing/SignerFlow'
import { doorSaleCancelNotice } from '@/lib/contracts/terms'
import { resolveOrgBrand, brandDocument } from '@/lib/org-brand'
import { esignDisclosure } from '@/lib/signing/consent'
import type { QuoteView } from '@/lib/quotes/load'

const COMPANY = { name: 'Acme Roofing', phone: '(704) 555-0100', email: 'office@acme.test' }
const BRAND = brandDocument(resolveOrgBrand({ ...COMPANY, address: '1 Main St\nConcord, NC 28025', settings: { brand: null } }))
const CONSENT = esignDisclosure(COMPANY)
const sent: Array<{ url: string; body: Record<string, unknown> }> = []
let scrolled: string[] = []

beforeEach(() => {
  sent.length = 0
  scrolled = []
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this.id) }
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    sent.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : {} })
    return { ok: false, status: 400, json: async () => ({ error: 'Server said no' }) }
  }) as never
})

const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
const hint = () => screen.queryByTestId('missing-hint')?.textContent ?? ''
/** The tap landed on `need-<key>`: scrolled there, focus inside it, the message inside it as an alert. */
function at(key: string, message: string) {
  const el = document.getElementById(`need-${key}`)!
  expect(scrolled[scrolled.length - 1]).toBe(`need-${key}`)
  expect(el.contains(document.activeElement)).toBe(true)
  const alert = screen.getByRole('alert')
  expect(el.contains(alert)).toBe(true)
  expect(alert.textContent).toBe(message)
  expect(el.className).toContain('outline-2')
  expect(sent).toHaveLength(0)
}
const box = (key: string) => document.getElementById(`need-${key}`)!.querySelector('input') as HTMLInputElement

const contract = (over: Record<string, unknown> = {}) => ({
  id: 'c1', agreement_type: 'installation', customer_name: 'Pat Lee', customer_email: 'pat@x.test', customer_phone: '7045550111', project_address: '12 Elm St',
  project_cost: 16325, total_squares: null, roofing_material: null, roof_color: 'Charcoal', scope_roof_replacement: true, scope_roof_repair: false, scope_gutters: false,
  scope_siding: false, scope_other: null, payment_method: 'insurance', finance_company: null, deposit_amount: 0, est_completion_date: null, exclusions: null,
  additional_products: null, notes: null, rep_name: 'Sam', rep_title: '', rep_signature_data: '', rep_signed_at: '2026-11-01T12:00:00Z', ...over,
}) as never
const showContract = (over: Record<string, unknown> = {}, consent: typeof CONSENT | null = CONSENT) =>
  render(<ContractForm contract={contract(over)} token="tok" brand={BRAND} consent={consent} cancellationNotice={{ transactionDate: '2026-12-21', cancelBy: '2026-12-24' } as never} />)

describe('contract', () => {
  it('walks every missing item in the order it was always checked, then sends once', async () => {
    showContract()
    const go = () => tap('Sign Agreement')
    const fill = (key: string) => type(box(key), 'PL')
    expect(screen.getByTestId('bar-total').textContent).toBe('Project cost$16,325')
    go(); at('name', 'Please enter your printed name'); type(box('name'), 'Pat Lee')
    go(); at('signature', 'Please sign the agreement'); tap('draw')
    for (const key of ['changeOrders', 'propertyCondition', 'color']) { go(); at(key, 'Please initial all acknowledgement sections'); fill(key) }
    go(); at('insurance', 'Please initial the insurance acknowledgement section'); fill('insurance')
    expect(hint()).toBe('Last step: agree to sign electronically')
    go(); at('consent', 'Please agree to sign electronically before you sign.'); fireEvent.click(box('consent'))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(hint()).toBe('')
    await act(async () => { go() })
    expect(sent).toHaveLength(1)
    expect(sent[0].url).toBe('/api/contracts/sign')
    expect(sent[0].body).toMatchObject({ token: 'tok', printName: 'Pat Lee' })
    expect(screen.getByRole('alert').textContent).toBe('Server said no')
  })

  it('contingency: one initial, and no price in the bar', () => {
    showContract({ agreement_type: 'contingency' }, null)
    expect(screen.queryByTestId('bar-total')).toBeNull()
    type(box('name'), 'Pat Lee'); tap('draw'); tap('Sign Agreement')
    at('insurance', 'Please initial the insurance contingency acknowledgement')
  })

  it('repair: the initials, then the insurance initial', () => {
    showContract({ agreement_type: 'repair' }, null)
    type(box('name'), 'Pat Lee'); tap('draw'); tap('Sign Agreement')
    at('changeOrders', 'Please add your initials'); type(box('changeOrders'), 'PL')
    tap('Sign Agreement'); at('insurance', 'Please initial the insurance acknowledgement section')
  })

  it('the hint by the button takes them to the first missing item', () => {
    showContract()
    expect(hint()).toBe('7 left. Next: your name')
    fireEvent.click(screen.getByTestId('missing-hint'))
    at('name', 'Please enter your printed name')
  })
})

describe('change order', () => {
  const show = (over: Record<string, unknown> = {}) => render(<ChangeOrderForm token="tok" companyName="Acme Roofing" phone={COMPANY.phone} email={COMPANY.email} consent={CONSENT}
    changeOrder={{ id: 'co1', co_number: 'CO-1', description: 'Add gutters', customer_print_name: '', updated_total: 16825, original_amount: 16325, address: '12 Elm St', ...over } as never} />)
  const go = () => tap(/^Sign change order$/i)

  it('name, signature, consent, then sends', async () => {
    show()
    go(); at('name', 'Please enter your printed name.'); type(box('name'), 'Pat Lee')
    go(); at('signature', 'Please add your signature.'); tap('draw')
    expect(hint()).toBe('Last step: agree to sign electronically')
    go(); at('consent', 'Please agree to sign electronically before you sign.'); fireEvent.click(box('consent'))
    await act(async () => { go() })
    expect(sent).toHaveLength(1)
    expect(screen.getByRole('alert').textContent).toBe('Server said no')
  })

  it.each([[16325, 'This change +$500.00'], [17000, 'This change -$175.00']])('states the change from the stored totals (%s before)', (before, text) => {
    show({ original_amount: before })
    expect(screen.getByTestId('change-amount').textContent?.replace('−', '-')).toBe(text)
    expect(screen.getByText('New total $16,825.00')).toBeTruthy()
    expect(screen.getByText(/12 Elm St/)).toBeTruthy()
    expect(screen.getByTestId('customer-contact').querySelector('a[href^="tel:"]')).toBeTruthy()
    expect(screen.getByTestId('customer-contact').querySelector('a[href^="mailto:"]')).toBeTruthy()
  })

  it('no earlier total on file = no change line', () => {
    show({ original_amount: 0 })
    expect(screen.queryByTestId('change-amount')).toBeNull()
  })
})

describe('signer flow', () => {
  const field = { id: 'f1', kind: 'signature', required: true, mine: true, roleKey: 'a', roleLabel: 'Tenant', page: 1, x: 0, y: 0, w: 0.3, h: 0.05 }
  const show = (fields: unknown[]) => render(<SignerFlow token="tok" title="Lease" companyName="Acme Roofing" signerName="" roleLabel="Tenant" fields={fields as never} consent={CONSENT} declineEnabled={false} alreadySigned={false} completed={false} waitingFor={null} />)

  it('says what is left above the main button', () => {
    show([field, { ...field, id: 'f2', kind: 'text', y: 0.5 }])
    tap('Start')
    expect(hint()).toBe('2 left. Next: signature')
  })

  it('the finish button is never dead: name, then consent', async () => {
    show([])
    tap('Start') // nothing to fill: straight to the finish sheet
    tap('Sign and finish'); at('name', 'Type your full name.'); type(box('name'), 'Pat Lee')
    expect(hint()).toBe('Last step: agree to sign electronically')
    tap('Sign and finish'); at('consent', 'Please check the box to agree to sign electronically.'); fireEvent.click(box('consent'))
    await act(async () => { tap('Sign and finish') })
    expect(sent.map((s) => s.url)).toEqual(['/api/signing/requests/sign'])
  })
})

const quote = (over: Partial<QuoteView> = {}): QuoteView => ({
  state: 'open', company: { ...COMPANY, logoHref: null, word: 'Estimate' }, customerName: 'Pat Doe', address: '12 Maple Ct', title: 'Mowing', number: 'P-1', scope: '', hideLinePrices: true,
  price: { totalCents: 180000, discountCents: 0, taxRows: [], autoLines: [] }, required: [], options: [], recurring: [], recurringTerms: [], lines: [], terms: '', fingerprint: 'fp',
  hasOneTime: true, depositMode: 'none', depositPercent: 0, depositFixedCents: 0, tax: { rate: 0, rules: [] }, approval: null, doorNotice: undefined, inPerson: null, drawnSignature: false,
  ...over,
} as never)
const showQuote = (over: Partial<QuoteView> = {}) => render(<QuoteClient token="tok" view={quote(over)} />)
const visit = { id: 'p1', name: 'Mowing', description: '', detail: '$45 per visit · Apr 1–Oct 31', optional: false, defaultOn: false }
const wash = { id: 'sw', name: 'Soft wash', description: '', detail: '$300 · one wash on Tuesday, January 5, 2027 · due after the wash', optional: false, defaultOn: false }

describe('quote', () => {
  it('name, then the tick box, then sends once', async () => {
    showQuote()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Your estimate from Acme Roofing')
    tap('Approve'); at('name', 'Your name is missing.'); type(box('name'), 'Pat Doe')
    expect(hint()).toBe('Last step: check the box')
    tap('Approve'); at('agree', 'Please check the box to agree'); fireEvent.click(box('agree'))
    await act(async () => { tap('Approve') })
    expect(sent.map((s) => s.url)).toEqual(['/api/q/tok/approve'])
    expect(screen.getByRole('alert').textContent).toBe('Server said no')
  })

  it('door soft wash: name, finger signature, electronic consent, tick; the price is by the button', () => {
    showQuote({ drawnSignature: true, hasOneTime: false, recurring: [wash], inPerson: { disclosure: CONSENT, codeRequired: false } as never, doorNotice: doorSaleCancelNotice({ transactionDate: '2026-12-21', cancelBy: '2026-12-24', sellerName: 'Acme LLC', sellerAddress: ['1 Main St'] }) })
    expect(screen.getByTestId('bar-price').textContent).toBe('$300 · due after the wash')
    expect(box('name').value).toBe('Pat Doe') // a drawn signature starts with their name, as before
    type(box('name'), '')
    tap('Approve'); at('name', 'Your name is missing.'); type(box('name'), 'Pat Doe')
    tap('Approve'); at('signature', 'Sign with your finger in the box to approve'); tap('draw')
    tap('Approve'); at('consent', 'Please check the box to agree to sign electronically'); fireEvent.click(box('consent'))
    tap('Approve'); at('agree', 'Please check the box to agree')
  })

  it('one recurring line: its own stated price; anything unclear shows none', () => {
    const { unmount } = showQuote({ hasOneTime: false, recurring: [visit] })
    expect(screen.getByTestId('bar-price').textContent).toBe('$45 per visit')
    unmount()
    for (const recurring of [[visit, { ...visit, id: 'p2' }], [{ ...visit, detail: 'Priced after the first visit' }]]) {
      const r = showQuote({ hasOneTime: false, recurring })
      expect(screen.queryByTestId('bar-price')).toBeNull()
      r.unmount()
    }
  })

  it('one-time plus recurring: each chosen line’s price under the total, as the page states it', () => {
    const two = { ...visit, id: 'p2', detail: '$60 per visit + tax · May', optional: true }
    const { unmount } = showQuote({ recurring: [visit, two] })
    expect(screen.getByTestId('bar-plus').textContent).toBe('+ $45 per visit')
    unmount()
    const both = showQuote({ recurring: [visit, { ...two, optional: false }] })
    expect(screen.getByTestId('bar-plus').textContent).toBe('+ $45 per visit, + $60 per visit + tax')
    both.unmount()
    showQuote({ recurring: [visit, { ...two, optional: false, detail: 'Priced after the first visit' }] })
    expect(screen.queryByTestId('bar-plus')).toBeNull()
  })

  it('no phone and no email: no Questions line', () => {
    showQuote({ company: { name: 'Acme Roofing', phone: '', email: '', logoHref: null } })
    expect(screen.queryByTestId('customer-contact')).toBeNull()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Your quote from Acme Roofing')
  })
})
