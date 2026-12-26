import { act, render, screen } from '@testing-library/react'
import type { SupabaseClient } from '@supabase/supabase-js'

import FileHeader from '@/components/customer-file/FileHeader'
import { HARNESS_FILE_CTX } from '@/e2e/fixtures'
import { loadUpload, uploadNext } from '@/lib/customer-file/job-next'
import { newestContractFile } from '@/lib/contracts/contract-file'
import { hasGivenQuote } from '@/lib/contracts/live-quotes'
import { canRecordMoney } from '@/lib/financials-access'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn() }), useParams: () => ({}), usePathname: () => '/c/c1/d/d2', useSearchParams: () => new URLSearchParams() }))
jest.mock('@/lib/supabase/client', () => ({ createClientBrowser: () => ({}) }))
jest.mock('@/lib/contracts/contract-file', () => ({ newestContractFile: jest.fn() }))
jest.mock('@/lib/financials-access', () => ({ canRecordMoney: jest.fn() }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: jest.fn() }))

const admin = {} as SupabaseClient
const who = { userId: 'u', profile: { id: 'u' } as never }
const stage = { label: 'Get it signed', tab: 'sales' as const }
const base = '/c/c1/d/d2'
const barred = resolveSalesDocAccessBarred as jest.Mock
const money = canRecordMoney as jest.Mock
const file = newestContractFile as jest.Mock
const next = async (facts: { unfinished: boolean; signed: boolean; quoteGiven: boolean }) => uploadNext(await loadUpload(admin, 'o', 'd2', who, facts), stage, base)

beforeEach(() => {
  barred.mockResolvedValue(false)
  money.mockResolvedValue(false)
  file.mockResolvedValue(null)
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ permissions: [] }) })) as never
})

const create = { label: 'Create the job', tab: 'sales', href: `${base}/sales?fix=spot&at=unfinished_upload&why=Finish%20here` }
const waiting = { label: 'Waiting on the office', tab: 'sales', waiting: true }

describe('a saved signed contract with no job', () => {
  it('someone who may finish it gets the button to the row', async () => expect(await next({ unfinished: true, signed: true, quoteGiven: true })).toEqual(create))
  it('someone barred from sales documents waits on the office', async () => {
    barred.mockResolvedValue(true)
    expect(await next({ unfinished: true, signed: true, quoteGiven: true })).toEqual(waiting)
  })
  it('a file waiting for its price with no quote needs the office', async () => {
    file.mockResolvedValue({ path: 'p', name: 'signed.pdf' })
    const facts = { unfinished: false, signed: false, quoteGiven: false }
    expect(await next(facts)).toEqual(waiting)
    money.mockResolvedValue(true)
    expect(await next(facts)).toEqual(create)
  })
  it('a finished sale keeps its own next step, and no file is looked for', async () => {
    file.mockClear()
    expect(await next({ unfinished: false, signed: true, quoteGiven: true })).toEqual(stage)
    expect(file).not.toHaveBeenCalled()
  })
})

describe('a quote the customer was given (the server’s own rule)', () => {
  it('a declined quote does not count, so a closer is not offered what the server would refuse', async () => {
    expect(hasGivenQuote([{ status: 'declined' }])).toBe(false)
    expect(hasGivenQuote([{ status: 'declined' }, { status: 'draft' }])).toBe(false)
    expect(hasGivenQuote([{ status: 'declined' }, { status: 'sent' }])).toBe(true)
    expect(hasGivenQuote([{ status: 'draft', accepted_at: '2026-12-20' }])).toBe(true)
    file.mockResolvedValue({ path: 'p', name: 'signed.pdf' })
    expect(await next({ unfinished: false, signed: false, quoteGiven: hasGivenQuote([{ status: 'declined' }]) })).toEqual(waiting)
  })
})

describe('the header', () => {
  const draw = async (n: object) => {
    render(<FileHeader ctx={{ ...HARNESS_FILE_CTX, next: n } as never} />)
    await act(async () => { await Promise.resolve() })
  }
  it('shows one button to the row', async () => {
    await draw(create)
    expect(screen.getByRole('link', { name: /Create the job/ })).toHaveAttribute('href', create.href)
    // Outline on a phone (globals.css), so the row's button is the one gold button.
    expect(screen.getByRole('link', { name: /Create the job/ })).toHaveClass('file-bar-quiet')
  })
  it('shows words and no button while the office has it', async () => {
    await draw(waiting)
    expect(screen.getByText('Waiting on the office')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Waiting on the office/ })).not.toBeInTheDocument()
  })
})
