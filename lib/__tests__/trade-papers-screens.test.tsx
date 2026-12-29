/** @jest-environment jsdom */
import '@/lib/test-helpers/jsdom-text-encoder'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))
const undoNotes: Array<Array<{ text: string; danger?: boolean }> | null | undefined> = []
jest.mock('@/components/ui/toast', () => ({
  toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn(), dismiss: jest.fn(), undo: jest.fn((_m: string, _u: () => void, _ms?: number, _a?: unknown, o?: { note?: Array<{ text: string }> | null }) => (undoNotes.push(o?.note), 't1')) }),
}))
const mockConfirm = jest.fn(async () => true)
jest.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: (...a: unknown[]) => mockConfirm(...(a as [])) }))
const mockPut = jest.fn(async (..._a: unknown[]) => ({ error: null as { message: string } | null }))
jest.mock('@/lib/supabase/client', () => ({ uploadToSignedUrl: (...a: unknown[]) => mockPut(...a) }))

import ScheduleJobModal from '@/components/ops/ScheduleJobModal'
import { heldPreview, MoveSheet, useScheduleMoves, type ScheduleCrew } from '@/components/schedule/schedule-kit'
import TradePapersDialog from '@/components/subs/TradePapersDialog'
import { dispatchCards, type DispatchCard } from '@/lib/dispatch'
import { bestFit } from '@/lib/dispatch-week'
import type { PapersRow } from '@/lib/trade-papers'

const row: PapersRow = { id: 's1', name: 'Peak Framing', insurance_expiry: '2026-12-01', workers_comp_expiry: null, license_number: null, license_expiry: null, w9_on_file: false, files: [] }
const calls: Array<{ url: string; method: string; body: Record<string, unknown> | null }> = []
beforeEach(() => {
  calls.length = 0
  undoNotes.length = 0
  mockConfirm.mockClear()
  globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null })
    return { ok: true, status: 200, json: async () => ({ ok: true, paperId: 'p1', bucket: 'b', storagePath: 'x', token: 't', subs: [] }) }
  }) as never
})

describe('the papers dialog', () => {
  const show = () => {
    const onChanged = jest.fn(async () => undefined)
    const onClose = jest.fn()
    render(<TradePapersDialog row={row} today="2026-12-28" onClose={onClose} onChanged={onChanged} />)
    return { onChanged, onClose }
  }
  it('sends only the date that changed; a double tap saves once', async () => {
    const { onClose } = show()
    expect(screen.getAllByText('Expired Dec 1, 2026')[0]).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true)
    fireEvent.change(screen.getByLabelText('Insurance expires'), { target: { value: '2027-12-01' } })
    const save = screen.getByRole('button', { name: 'Save' })
    fireEvent.click(save)
    fireEvent.click(save)
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(calls).toEqual([{ url: '/api/admin/subs/s1/papers', method: 'PATCH', body: { insurance_expiry: '2027-12-01' } }])
  })
  it('a dropped file goes slot → storage → recorded, and keeps a date being typed', async () => {
    const { onChanged } = show()
    fireEvent.change(screen.getByLabelText('Workers’ comp expires'), { target: { value: '2027-05-01' } })
    const file = new File(['%PDF-'], 'cert.pdf', { type: 'application/pdf' })
    await act(async () => void fireEvent.drop(screen.getAllByRole('button', { name: 'Drop a copy or tap' })[0], { dataTransfer: { files: [file] } }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(calls.map((c) => c.body)).toEqual([{ kind: 'insurance', filename: 'cert.pdf', size: 5 }, { paperId: 'p1' }])
    expect(mockPut).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('Workers’ comp expires')).toHaveProperty('value', '2027-05-01')
  })
  it('on a phone each paper is one line; tapping one opens it and closes the other', () => {
    show()
    const line = (name: RegExp) => screen.getAllByRole('button', { name }).find((b) => b.hasAttribute('aria-expanded')) as HTMLElement
    expect(line(/^Insurance/).getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(line(/^Insurance/))
    fireEvent.click(line(/^W-9/))
    expect([line(/^Insurance/), line(/^W-9/)].map((b) => b.getAttribute('aria-expanded'))).toEqual(['false', 'true'])
  })
  it('clearing a saved date asks first', async () => {
    show()
    fireEvent.change(screen.getByLabelText('Insurance expires'), { target: { value: '' } })
    mockConfirm.mockResolvedValueOnce(false)
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save' })))
    expect(mockConfirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Clear the insurance date (Dec 1, 2026)?' }))
    expect(calls).toEqual([])
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save' })))
    expect(calls.map((c) => c.body)).toEqual([{ insurance_expiry: null }])
  })
  it('closing with an unsaved date asks first', async () => {
    const { onClose } = show()
    fireEvent.change(screen.getByLabelText('Insurance expires'), { target: { value: '2027-12-01' } })
    mockConfirm.mockResolvedValueOnce(false)
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Close' })))
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('scheduling warns', () => {
  const papers = { insurance_expiry: '2027-01-04', workers_comp_expiry: null, license_expiry: null }
  const trade = { id: 't1', trade: 'framing', label: 'Framing', scheduled_date: '2027-01-04', scheduled_time_start: null, install_days: 1, assigned_sub_id: 's1' }
  it('job page: the line shows when the work runs past the date, and Save still works', async () => {
    const onSave = jest.fn()
    render(<ScheduleJobModal trade={trade} jobLabel="26-0001" subs={[{ id: 's1', company_name: 'Peak Framing', services: [], papers }]} onClose={jest.fn()} onSave={onSave} />)
    const warning = 'Peak Framing’s insurance is only good to Jan 4, 2027.'
    expect(screen.queryByText(warning)).toBeNull()
    fireEvent.change(document.querySelector('#trade-date') as Element, { target: { value: '2027-01-05' } })
    expect(screen.getByText(warning)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onSave).toHaveBeenCalled())
  })
  it('with the owner’s setting on, Save is off for a day past the date and on for the day it already has', () => {
    render(<ScheduleJobModal trade={{ ...trade, scheduled_date: '2027-01-05' }} jobLabel="26-0001" subs={[{ id: 's1', company_name: 'Peak Framing', services: [], papers: { ...papers, block: true } }]} onClose={jest.fn()} onSave={jest.fn()} />)
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', false)
    fireEvent.change(document.querySelector('#trade-date') as Element, { target: { value: '2027-01-06' } })
    expect(screen.getByText(/setting stops this booking/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true)
  })
  it('Best never names a crew the setting refuses; without the setting it still may', () => {
    const card = { ...dispatchCards({ day: '2027-01-06', today: '2027-01-04', scheduled: [], queue: [], visits: [], tradeLabel: () => 'Framing' })[0], key: 'k', id: 'k', kind: 'trade', column: 'unassigned', start: null, installDays: 1, hours: 8 } as never
    const fit = (block: boolean) => bestFit({ card, crews: [{ id: 's1', name: 'Peak', papers: { ...papers, block } }], matches: () => true, days: ['2027-01-06'], today: '2027-01-04', cellCardsOn: () => [] })
    expect([fit(true), fit(false)?.crew]).toEqual([null, 's1'])
  })
  it('a crew with no papers data (switch off) shows nothing', () => {
    render(<ScheduleJobModal trade={{ ...trade, scheduled_date: '2030-01-05' }} jobLabel="26-0001" subs={[{ id: 's1', company_name: 'Peak Framing', services: [] }]} onClose={jest.fn()} onSave={jest.fn()} />)
    expect(screen.queryByText(/only good to/)).toBeNull()
  })
  it('schedule board: the drop saves and the toast carries the warning', async () => {
    const scheduled = { id: 't1', job_id: 'j1', job_number: '26-0001', trade: 'framing', customer_name: 'Cole', address_text: '1 Elm', lot_label: null, scheduled_date: '2027-01-04', scheduled_time_start: null, install_days: 1, assigned_sub_id: 's1', status: 'scheduled' }
    const card = dispatchCards({ day: '2027-01-04', today: '2027-01-04', scheduled: [scheduled], queue: [], visits: [], tradeLabel: () => 'Framing' })[0]
    const crews: ScheduleCrew[] = [{ id: 's1', name: 'Peak Framing', services: [], phone: null, schedulingEmail: null, papers }]
    const postFn = jest.fn(async () => ({ ok: true, status: 200, body: { calendar: 'synced', subNotified: true } }))
    const { result } = renderHook(() => useScheduleMoves({ crews, canEdit: true, onChanged: jest.fn(), postFn: postFn as never }))
    await act(async () => void (await result.current.move([{ card, target: { fromDay: '2027-01-04', day: '2027-01-06', crew: 's1' } }])))
    expect(postFn).toHaveBeenCalledTimes(1)
    expect(undoNotes[0]).toEqual([{ text: 'Peak Framing’s insurance is only good to Jan 4, 2027', danger: true }])
  })
})

describe('a service visit is never asked for papers, even with the owner’s setting on', () => {
  const crews: ScheduleCrew[] = [
    { id: 's0', name: 'Old Crew', services: [], phone: null, schedulingEmail: null },
    { id: 's1', name: 'Peak Framing', services: [], phone: null, schedulingEmail: null, papers: { insurance_expiry: '2026-12-01', workers_comp_expiry: null, license_expiry: null, askMissing: true, block: true } },
  ]
  const job = dispatchCards({ day: '2027-01-04', today: '2027-01-04', scheduled: [{ id: 't1', job_id: 'j1', job_number: '26-0001', trade: 'framing', customer_name: 'Cole', address_text: '1 Elm', scheduled_date: '2027-01-04', scheduled_time_start: null, install_days: 1, assigned_sub_id: 's0', status: 'scheduled' }], queue: [], visits: [], tradeLabel: () => 'Framing' })[0]
  const visit: DispatchCard = { ...job, key: 'visit:v1', id: 'v1', kind: 'visit' }
  const over = (card: DispatchCard) => heldPreview({ cards: [card], fromDay: '2027-01-04' } as never, { day: '2027-01-06', crew: 's1' }, () => [], crews, '2027-01-04')
  const sheet = (card: DispatchCard, onMove = jest.fn()) => (render(<MoveSheet card={card} fromDay="2027-01-04" crews={crews} days={['2027-01-04', '2027-01-05', '2027-01-06']} today="2027-01-04" dayHours={8} cellCardsOn={() => []} onMove={onMove} onClose={() => {}} />), onMove)

  it('by drag: the job is refused, the visit takes the drop, saves, and says nothing', async () => {
    expect(over(job)).toMatchObject({ ok: false, text: 'Papers out of date' })
    expect(over(visit)).toMatchObject({ ok: true })
    expect(over(visit).text).not.toMatch(/papers/i)
    const postFn = jest.fn(async () => ({ ok: true, status: 200, body: {} }))
    const { result } = renderHook(() => useScheduleMoves({ crews, canEdit: true, onChanged: jest.fn(), postFn: postFn as never }))
    await act(async () => void (await result.current.move([{ card: visit, target: { fromDay: '2027-01-04', day: '2027-01-06', crew: 's1' } }])))
    expect(postFn).toHaveBeenCalled()
    expect(JSON.stringify(undoNotes)).not.toMatch(/insurance/)
  })
  it('by Move sheet: no papers line, and Book works; the job’s Book is off', async () => {
    const onMove = sheet(visit)
    fireEvent.click(screen.getByRole('radio', { name: /Peak Framing/ }))
    expect(screen.queryByText(/only good to|Papers out of date|No insurance/)).toBeNull()
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /^Book / })))
    expect(onMove).toHaveBeenCalledWith(expect.objectContaining({ target: expect.objectContaining({ crew: 's1' }) }))
  })
  it('the same crew on a job, by Move sheet: refused', () => {
    sheet(job)
    fireEvent.click(screen.getByRole('radio', { name: /Peak Framing/ }))
    expect(screen.getByText(/setting stops this booking/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Book / })).toHaveProperty('disabled', true)
  })
})
