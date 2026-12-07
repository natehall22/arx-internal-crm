/**
 * Scope of work on the agreement (Nathan, 2026-12-07): the quote's scope is prefilled in Send Agreement, stored on the
 * contract, and printed on the signing screen and the PDF (own "Scope of Work" pages, whitespace kept, page breaks clean).
 * Empty → no section anywhere and the PDF is byte-identical to the golden.
 */
import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import path from 'path'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

jest.mock('jspdf', () => {
  const { TextEncoder, TextDecoder } = require('util')
  Object.assign(globalThis, { TextEncoder, TextDecoder })
  return jest.requireActual('jspdf/dist/jspdf.node.min.js')
})
jest.mock('@/components/contracts/SignaturePad', () => ({
  __esModule: true,
  default: ({ onChange }: { onChange?: (v: string) => void }) => (
    <button type="button" onClick={() => onChange?.('data:image/png;base64,xx')}>
      test-sign
    </button>
  ),
}))
jest.mock('@/components/AddressAutocomplete', () => ({
  __esModule: true,
  default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <input aria-label="address" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}))

import pdfGolden from './fixtures/brand-documents-golden.json'
import ContractSigningForm from '@/app/contracts/sign/[token]/CustomerSigningForm'
import ContractModal from '@/components/contracts/ContractModal'
import { generateContractPdf } from '@/lib/contracts/generatePdf'
import {
  cleanContractScope,
  CONTRACT_SCOPE_OF_WORK_NOTE,
  contractScopeOfWork,
  noticeOfCancellation,
} from '@/lib/contracts/terms'
import { brandDocument, resolveOrgBrand } from '@/lib/org-brand'

const DOC = brandDocument(
  resolveOrgBrand({
    name: 'Green Acres Lawn',
    phone: '(555) 010-0000',
    email: 'office@greenacres.example',
    address: '1 Test Rd\nSpringfield, IL 62701',
    settings: { brand: null },
  } as never),
)
const PROD_DOC = brandDocument(
  resolveOrgBrand({
    name: 'ARX Roofing & Exteriors',
    phone: '(704) 313-8834',
    email: 'info@arxroofing.com',
    address: '4101 Woodbury Ter NW\nConcord, NC 28027',
    settings: { brand: null },
  } as never),
)

const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
function pdfTextRuns(buf: Buffer): string[] {
  const src = buf.toString('latin1')
  const runs: string[] = []
  const re = /\(((?:\\.|[^\\)])*)\) Tj/g
  for (let m = re.exec(src); m; m = re.exec(src)) runs.push(m[1].replace(/\\([()\\])/g, '$1'))
  return runs
}
const pageCount = (buf: Buffer) => (buf.toString('latin1').match(/\/Type \/Page\b(?!s)/g) ?? []).length
// Same as the golden test: the random /ID is not content.
const sha = (b: Buffer) => createHash('sha256').update(b.toString('latin1').replace(/\/ID \[ <[0-9A-F]+> <[0-9A-F]+> \]/, '/ID'), 'latin1').digest('hex')

const SCOPE = [
  'Insurance scope - 32.5 SQ',
  '',
  'Tear-off:',
  '  - Remove 1 layer architectural shingles',
  '  - Replace rotted decking as needed (first 2 sheets included)',
  'Framing repair at rear valley',
].join('\n')

const row = (t: string, over: Record<string, unknown> = {}) =>
  ({ ...pdfGolden.contractBase, agreement_type: t, rep_signature_data: '', rep_name: 'Sam Rep', ...over }) as never
const notice = noticeOfCancellation(pdfGolden.contractBase.customer_signed_at, DOC)

describe('terms helpers', () => {
  it('cleanContractScope keeps lines and indentation, cleans ends, caps', () => {
    expect(cleanContractScope('\r\n a\r\n\tb  \r\n\r\n')).toBe(' a\n    b')
    expect(cleanContractScope('   \n  ')).toBeNull()
    expect(cleanContractScope(null)).toBeNull()
    expect(cleanContractScope('x'.repeat(20001))).toBe('too_long')
  })
  it('folds once at save to what the PDF font prints (never "?"), collapses inner spaces, keeps indentation; idempotent', () => {
    const raw = '✓ Ice & water   shield\n  ✔ 2⅝" ring-shank nails, ¾ ply\nDeck 6′ x 8″ ✓ 👍🏽 done ✗\nJosé → haul away 🏠\n\t☃ snow guard'
    const v = cleanContractScope(raw) as string
    expect(v).toBe('- Ice & water shield\n  - 2 5/8" ring-shank nails, 3/4 ply\nDeck 6\' x 8" Yes done No\nJosé -> haul away\n    snow guard')
    expect(v).not.toMatch(/\?/)
    expect(cleanContractScope(v)).toBe(v)
  })
  it('fraction slashes: 1⁄2 and 1∕2 stay 1/2, never 12', () => {
    expect(cleanContractScope('1\u20442" drip edge, 3\u22158 gap')).toBe('1/2" drip edge, 3/8 gap')
  })
  it('a removed character between two digits becomes a space, never joins the numbers', () => {
    expect(cleanContractScope('Sheets 4\u{1F44D}8')).toBe('Sheets 4 8')
  })
  it('® © ™ kept; arrows mapped by pdfSafe, not stripped as emoji', () => {
    expect(cleanContractScope('IKO Dynasty® shingles™ © 2026\nRidge ↔ hip, gutter ➡ downspout, A → B')).toBe('IKO Dynasty® shingles™ © 2026\nRidge <-> hip, gutter -> downspout, A -> B')
    expect(cleanContractScope('IKO Dynasty®\uFE0F')).toBe('IKO Dynasty®')
  })
  it('removed symbols leave no stray indentation or double spaces; real indentation kept', () => {
    expect(cleanContractScope('★ ⚠ Note: watch the skylight')).toBe('Note: watch the skylight')
    expect(cleanContractScope('Tear-off\n  ★ Note\nDeck 👍🏽 done')).toBe('Tear-off\n  Note\nDeck done')
  })
  it('soft hyphen dropped (invisible on screen, "-" in the PDF)', () => {
    expect(cleanContractScope('under\u00ADlayment')).toBe('underlayment')
  })
  it('contractScopeOfWork: none for contingency or blank', () => {
    expect(contractScopeOfWork({ agreement_type: 'installation', scope_of_work: 'A' })).toBe('A')
    expect(contractScopeOfWork({ agreement_type: 'repair', scope_of_work: 'A' })).toBe('A')
    expect(contractScopeOfWork({ agreement_type: 'contingency', scope_of_work: 'A' })).toBeNull()
    expect(contractScopeOfWork({ agreement_type: 'installation', scope_of_work: ' ' })).toBeNull()
    expect(contractScopeOfWork({ agreement_type: 'installation' })).toBeNull()
  })
})

describe('contract PDF', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date(pdfGolden.now), doNotFake: ['nextTick', 'setImmediate'] }))
  afterEach(() => jest.useRealTimers())

  it('empty or blank scope prints exactly what a contract without the field prints (golden hashes, org-brand-documents.test)', async () => {
    for (const t of ['installation', 'repair', 'contingency']) {
      const base = sha(await generateContractPdf({ ...pdfGolden.contractBase, agreement_type: t } as never, PROD_DOC))
      for (const scope of [null, '', '  \n ']) {
        const buf = await generateContractPdf({ ...pdfGolden.contractBase, agreement_type: t, scope_of_work: scope } as never, PROD_DOC)
        expect(sha(buf)).toBe(base)
      }
    }
  })

  it('installation: own Scope of Work page after the Order Form, indentation kept, reference line, 8 pages counted', async () => {
    const buf = await generateContractPdf(row('installation', { scope_of_work: SCOPE }), DOC)
    const runs = pdfTextRuns(buf)
    expect(pageCount(buf)).toBe(8)
    expect(runs).toContain('Scope of work: see page 3 (part of this Agreement).')
    const title = runs.indexOf('Scope of Work')
    expect(title).toBeGreaterThan(runs.findIndex((r) => r.startsWith('Print Name:')))
    expect(title).toBeLessThan(runs.indexOf('Terms And Conditions'))
    expect(runs[title + 1]).toBe(CONTRACT_SCOPE_OF_WORK_NOTE)
    expect(runs).toContain('  - Remove 1 layer architectural shingles')
    expect(runs).toContain('Framing repair at rear valley')
    expect(runs.filter((r) => /^Page \d+ of \d+ \|/.test(r)).map((r) => r.split(' |')[0])).toEqual(
      Array.from({ length: 8 }, (_, i) => `Page ${i + 1} of 8`),
    )
  })

  it('long text wraps across pages: (continued) heading, footers count every page, no line too wide, long words broken', async () => {
    const long = Array.from({ length: 160 }, (_, i) => `${i % 5 === 0 ? '' : '    '}Line ${i + 1}: replace drip edge, starter, ridge cap and all flashing per manufacturer spec`).join('\n') +
      '\n' + 'X'.repeat(400)
    const buf = await generateContractPdf(row('installation', { scope_of_work: long }), DOC)
    const runs = pdfTextRuns(buf)
    const pages = pageCount(buf)
    expect(pages).toBeGreaterThan(9)
    expect(runs.filter((r) => r === 'Scope of Work (continued)').length).toBe(pages - 8)
    const footers = runs.filter((r) => /^Page \d+ of \d+ \|/.test(r)).map((r) => r.split(' |')[0])
    expect(footers).toEqual(Array.from({ length: pages }, (_, i) => `Page ${i + 1} of ${pages}`))
    expect(runs).toContain(`Scope of work: see pages 3-${pages - 5} (part of this Agreement).`)
    // every scope line fits the 512pt content width at 10pt Helvetica (~0.6em max glyph): nothing near 100 X's on one line
    const xRuns = runs.filter((r) => /^X+$/.test(r))
    expect(xRuns.length).toBeGreaterThan(1)
    expect(xRuns.join('').length).toBe(400)
    expect(runs).toContain('    Line 2: replace drip edge, starter, ridge cap and all flashing per manufacturer spec')
    // the rest of the agreement still follows the scope
    expect(runs.indexOf('Terms And Conditions')).toBeGreaterThan(runs.lastIndexOf('Scope of Work (continued)'))
  })

  it('repair: page 2 is the scope, "Page 1 of 2"', async () => {
    const buf = await generateContractPdf(row('repair', { scope_of_work: SCOPE }), DOC)
    const runs = pdfTextRuns(buf)
    expect(pageCount(buf)).toBe(2)
    expect(runs).toContain('Scope of work: see page 2 (part of this Agreement).')
    expect(runs.filter((r) => /^Page \d+ of \d+ \|/.test(r)).map((r) => r.split(' |')[0])).toEqual(['Page 1 of 2', 'Page 2 of 2'])
    expect(runs).toContain('  - Replace rotted decking as needed (first 2 sheets included)')
  })

  it('contingency never prints a scope, even if one were stored', async () => {
    const buf = await generateContractPdf(row('contingency', { scope_of_work: SCOPE }), DOC)
    expect(pdfTextRuns(buf).join('\n')).not.toMatch(/Scope of Work|Tear-off/)
  })

  it('non-WinAnsi characters print safely (arrow, accents)', async () => {
    const buf = await generateContractPdf(row('installation', { scope_of_work: 'Tear-off → haul away\nJosé’s shed' }), DOC)
    const runs = pdfTextRuns(buf)
    expect(runs).toContain('Tear-off -> haul away')
  })
})

describe('signing screen', () => {
  it('shows its own Scope of Work section with the same text as the PDF (whitespace kept)', async () => {
    render(<ContractSigningForm contract={row('installation', { scope_of_work: SCOPE })} token="tok" brand={DOC} cancellationNotice={notice} />)
    const section = screen.getByTestId('contract-scope-of-work')
    expect(section.querySelector('h2')?.textContent).toBe('Scope of Work')
    const body = section.querySelector('.whitespace-pre-wrap') as HTMLElement
    expect(body.textContent).toBe(SCOPE)
    expect(body.className).toMatch(/text-black/)
    const runs = pdfTextRuns(await generateContractPdf(row('installation', { scope_of_work: SCOPE }), DOC))
    const start = runs.indexOf(CONTRACT_SCOPE_OF_WORK_NOTE)
    const end = runs.indexOf('Terms And Conditions')
    const pdf = norm(runs.slice(start, end).filter((r) => !/^Page \d+ of \d+ \|/.test(r)).join(' '))
    expect(norm(`${section.querySelectorAll('p')[0].textContent} ${body.textContent}`)).toBe(pdf)
  })

  it('screen text equals the text the PDF draws for ⅝, 6′ x 8″, ✓ and an emoji (folded at save)', async () => {
    const stored = cleanContractScope('Valley:   ✓ 2⅝" nails\n    Deck 6′ x 8″ 👍\n  - drip   edge') as string
    render(<ContractSigningForm contract={row('installation', { scope_of_work: stored })} token="tok" brand={DOC} cancellationNotice={notice} />)
    const shown = (screen.getByTestId('contract-scope-of-work').querySelector('.whitespace-pre-wrap') as HTMLElement).textContent as string
    const runs = pdfTextRuns(await generateContractPdf(row('installation', { scope_of_work: stored }), DOC))
    const start = runs.indexOf(CONTRACT_SCOPE_OF_WORK_NOTE) + 1
    const drawn = runs.slice(start, runs.findIndex((r, i) => i > start && /^Page \d+ of \d+ \|/.test(r))).map((r) => r.replace(/\\"/g, '"'))
    // line for line, spaces included: nothing for pdfSafe left to change
    expect(drawn.join('\n')).toBe(shown)
    expect(shown).toBe('Valley: Yes 2 5/8" nails\n    Deck 6\' x 8"\n  - drip edge')
  })

  it('screen equals PDF for slashes, ®, arrows, soft hyphen and removed symbols', async () => {
    const stored = cleanContractScope('★ IKO Dynasty® under\u00ADlayment\n  1\u20442" drip ↔ edge ⚠') as string
    render(<ContractSigningForm contract={row('repair', { scope_of_work: stored })} token="tok" brand={DOC} cancellationNotice={notice} />)
    const shown = (screen.getByTestId('contract-scope-of-work').querySelector('.whitespace-pre-wrap') as HTMLElement).textContent as string
    const runs = pdfTextRuns(await generateContractPdf(row('repair', { scope_of_work: stored }), DOC))
    const start = runs.indexOf(CONTRACT_SCOPE_OF_WORK_NOTE) + 1
    const drawn = runs.slice(start, runs.findIndex((r, i) => i > start && /^Page \d+ of \d+ \|/.test(r)))
    expect(Buffer.from(drawn.join('\n'), 'latin1').toString('latin1')).toBe(Buffer.from(shown, 'latin1').toString('latin1'))
    expect(shown).toBe('IKO Dynasty® underlayment\n  1/2" drip <-> edge')
  })

  it('no scope (or contingency): no section', () => {
    const a = render(<ContractSigningForm contract={row('installation')} token="tok" brand={DOC} cancellationNotice={notice} />)
    expect(screen.queryByTestId('contract-scope-of-work')).toBeNull()
    a.unmount()
    render(<ContractSigningForm contract={row('contingency', { scope_of_work: SCOPE })} token="tok" brand={DOC} cancellationNotice={notice} />)
    expect(screen.queryByTestId('contract-scope-of-work')).toBeNull()
  })
})

describe('Send Agreement modal', () => {
  let bodies: any[]
  beforeEach(() => {
    bodies = []
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/contracts/create')) {
        bodies.push(JSON.parse(String(init?.body)))
        return { ok: true, json: async () => ({ success: true }) } as Response
      }
      if (String(url).includes('/sale-credit')) {
        return { ok: true, json: async () => ({ closerUserId: 'u1', setterUserId: '', isSelfGenerated: true, people: [], locked: false, canChange: true }) } as Response
      }
      return { ok: true, json: async () => ({ users: [{ id: 'u1', full_name: 'Sam Rep' }] }) } as Response
    }) as never
  })

  const open = () =>
    render(
      <ContractModal
        isOpen
        onClose={() => undefined}
        opportunityId="opp-1"
        proposalId="p-1"
        customerName="Pat Customer"
        customerEmail="pat@example.test"
        customerPhone="5550100"
        projectAddress="12 Elm Street"
        projectCost={16325}
        scopeOfWork={SCOPE}
      />,
    )

  it('prefills the quote scope in a large editable box; hidden for contingency', () => {
    open()
    const box = screen.getByTestId('contract-scope-of-work-input') as HTMLTextAreaElement
    expect(box.value).toBe(SCOPE)
    expect(box.rows).toBeGreaterThanOrEqual(8)
    expect(box.className).toMatch(/text-gray-900/)
    const contingency = screen.queryByText('Insurance Contingency')
    if (contingency) {
      fireEvent.click(contingency)
      expect(screen.queryByTestId('contract-scope-of-work-input')).toBeNull()
    }
  })

  it('reopening keeps the text the rep edited or cleared in this session', () => {
    const view = (isOpen: boolean) => (
      <ContractModal isOpen={isOpen} onClose={() => undefined} opportunityId="opp-1" customerName="Pat" customerEmail="" customerPhone="" projectAddress="1 Elm" projectCost={100} scopeOfWork={SCOPE} />
    )
    const r = render(view(true))
    fireEvent.change(screen.getByTestId('contract-scope-of-work-input'), { target: { value: '' } })
    r.rerender(view(false))
    r.rerender(view(true))
    expect((screen.getByTestId('contract-scope-of-work-input') as HTMLTextAreaElement).value).toBe('')
    fireEvent.change(screen.getByTestId('contract-scope-of-work-input'), { target: { value: 'Only the valley' } })
    r.rerender(view(false))
    r.rerender(view(true))
    expect((screen.getByTestId('contract-scope-of-work-input') as HTMLTextAreaElement).value).toBe('Only the valley')
  })

  it('the length check counts the cleaned text (tabs expanded), the same string the server caps', () => {
    open()
    const box = screen.getByTestId('contract-scope-of-work-input') as HTMLTextAreaElement
    expect(box.getAttribute('maxlength')).toBeNull()
    fireEvent.change(box, { target: { value: '\t'.repeat(5000) + 'b' } })
    expect(screen.getByText(/20,001 \/ 20,000 characters/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Repair Agreement/ }))
    fireEvent.click(screen.getByRole('button', { name: /Next/ }))
    expect(screen.getByText(/The scope of work is too long/)).toBeTruthy()
  })

  it('the trimmed scope is what is sent to the create route', async () => {
    open()
    const box = screen.getByTestId('contract-scope-of-work-input') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'Tear-off only' } })
    fireEvent.click(screen.getByRole('button', { name: /^Repair Agreement/ }))
    fireEvent.click(screen.getByRole('button', { name: /Next/ }))
    fireEvent.click(screen.getByRole('button', { name: /Next/ }))
    await waitFor(() => expect(screen.getByText('test-sign')).toBeTruthy())
    const nameInputs = screen.getAllByRole('textbox')
    const repName = nameInputs.find((i) => (i as HTMLInputElement).value === '' && i.getAttribute('type') === 'text') as HTMLInputElement
    fireEvent.change(repName, { target: { value: 'Sam Rep' } })
    fireEvent.click(screen.getByText('test-sign'))
    fireEvent.click(screen.getByRole('button', { name: /Next/ }))
    expect(screen.getByTestId('contract-scope-of-work-review').textContent).toBe('Tear-off only')
    fireEvent.click(screen.getByRole('button', { name: 'Create & Send Agreement' }))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({ scopeOfWork: 'Tear-off only', proposalId: 'p-1', agreementType: 'repair' })
  })
})

describe('frozen after send', () => {
  it('the migration refuses any change to a stored scope (DB trigger), adds the column nullable with the same cap', () => {
    const sql = readFileSync(path.join(process.cwd(), 'supabase/migrations/202612070010_contract_scope_of_work.sql'), 'utf8')
    expect(sql).toMatch(/add column if not exists scope_of_work text;/)
    expect(sql).toMatch(/char_length\(scope_of_work\) <= 20000/)
    expect(sql).toMatch(/new\.scope_of_work is distinct from old\.scope_of_work then\s+raise exception/)
    expect(sql).toMatch(/before update of scope_of_work on public\.order_form_contracts/)
  })
})
