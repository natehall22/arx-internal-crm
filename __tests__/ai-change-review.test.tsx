// One-tap approve page (Nathan, 2026-12-18): one big Approve, a Decline, clear end states, a way back to the AI app.
import { act, fireEvent, render, screen } from '@testing-library/react'

import ReviewClient from '@/app/ai-changes/[id]/ReviewClient'

const base = {
  id: 'c1',
  appName: 'Claude',
  personName: 'Dana Whitfield',
  ttlMinutes: 30,
  title: 'Add a note to Smith, John',
  lines: [{ label: 'Note', value: 'Called, wants Thursday.' }],
  links: [{ label: 'Open customer', path: '/customers/1' }],
  warnings: [],
  status: 'pending',
  result: null,
  writesOn: true,
}

const answer = (status: number, body: object) => {
  global.fetch = jest.fn().mockResolvedValue({ ok: status >= 200 && status < 300, status, json: async () => body }) as never
}

describe('AI change review page', () => {
  afterEach(() => jest.restoreAllMocks())

  it('waiting: says who prepared it for whom, shows the exact change, Approve and Decline are large', () => {
    render(<ReviewClient {...base} />)
    expect(screen.getByRole('heading', { name: 'Approve this change?' })).toBeInTheDocument()
    expect(screen.getByText(/Nothing is saved until you tap Approve/)).toBeInTheDocument()
    expect(screen.getByText('Dana Whitfield')).toBeInTheDocument()
    expect(screen.getByText('Called, wants Thursday.')).toBeInTheDocument()
    expect(screen.getByText(/works for 30 minutes/)).toBeInTheDocument()
    for (const name of ['Approve', 'Decline']) expect(screen.getByRole('button', { name }).className).toMatch(/min-h-\[56px\]/)
  })

  it('Approve → Saved, record link, and "go back to the AI app"', async () => {
    answer(200, { ok: true, summary: 'Note added.', records: [{ label: 'Open Smith, John', path: '/customers/1' }] })
    render(<ReviewClient {...base} />)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Approve' })))
    expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe('/api/ai-changes/c1')
    expect(JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body)).toEqual({ decision: 'approve' })
    expect(screen.getByRole('heading', { name: 'Saved' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open Smith, John' })).toHaveAttribute('href', '/customers/1')
    expect(screen.getByText('You can go back to Claude now.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  })

  it('Decline → Declined, nothing saved, back line', async () => {
    answer(200, { ok: true, status: 'declined' })
    render(<ReviewClient {...base} />)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Decline' })))
    expect(screen.getByRole('heading', { name: 'Declined' })).toBeInTheDocument()
    expect(screen.getByText(/Nothing was saved/)).toBeInTheDocument()
    expect(screen.getByText('You can go back to Claude now.')).toBeInTheDocument()
  })

  it('a final refusal (409, e.g. expired or changed) shows the server reason and removes the buttons', async () => {
    answer(409, { error: 'This change expired (30 minutes). Ask the AI app for it again.', final: true })
    render(<ReviewClient {...base} />)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Approve' })))
    expect(screen.getByRole('heading', { name: 'Not saved' })).toBeInTheDocument()
    expect(screen.getByText(/expired \(30 minutes\)/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  })

  it('a 403 from the change engine (final) drops the buttons', async () => {
    answer(403, { error: 'The AI app was disconnected, so this change was not saved.', final: true })
    render(<ReviewClient {...base} />)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Approve' })))
    expect(screen.getByText(/AI app was disconnected/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  })

  it('a bare 403 (cross-site / support viewer) keeps the buttons and says reload', async () => {
    answer(403, { error: 'Forbidden' })
    render(<ReviewClient {...base} />)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Approve' })))
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't save from here. Reload and try again.")
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled()
    expect(screen.getByRole('heading', { name: 'Approve this change?' })).toBeInTheDocument()
  })

  it('a passing failure (500 / no connection) keeps the buttons for another try', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('offline')) as never
    render(<ReviewClient {...base} />)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Approve' })))
    expect(screen.getByRole('alert')).toHaveTextContent('No connection. Nothing was saved.')
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled()
  })

  it.each([
    ['expired', 'This link expired', /within 30 minutes/],
    ['declined', 'Declined', /Nothing was saved/],
    ['cancelled', 'Not saved', /Ask the AI app for it again/],
    ['failed', 'Not saved', /could not be saved/],
    ['applying', 'Saving…', /being saved/],
  ])('opened when already %s: clear state, no buttons', (status, heading, text) => {
    render(<ReviewClient {...base} status={status} />)
    expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument()
    expect(screen.getByText(text)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  })

  it('opened when already saved: Saved with its record links', () => {
    render(<ReviewClient {...base} status="applied" result={{ summary: 'Note added.', links: [{ label: 'Open Smith, John', path: '/customers/1' }] }} />)
    expect(screen.getByRole('heading', { name: 'Saved' })).toBeInTheDocument()
    expect(screen.getByText('Note added.')).toBeInTheDocument()
  })

  it('company switch off: explains, no buttons', () => {
    render(<ReviewClient {...base} writesOn={false} />)
    expect(screen.getByText(/turned off for your company/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  })
})
