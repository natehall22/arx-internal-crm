import * as React from 'react'
import { fireEvent, render, screen, waitFor, act } from '@testing-library/react'

import AddressAutocomplete, { type AddressPick } from '@/components/AddressAutocomplete'

const mockKey = jest.fn<string | undefined, []>()
const mockLoad = jest.fn<Promise<void>, []>()
const mockFetch = jest.fn()
const mockResolve = jest.fn()

jest.mock('@/lib/google-maps-client', () => ({
  googleMapsKey: () => mockKey(),
  loadPlacesLibrary: () => mockLoad(),
}))
jest.mock('@/lib/places-client', () => ({
  newSessionToken: () => 'tok',
  fetchSuggestions: (...a: unknown[]) => mockFetch(...a),
  resolveSuggestion: (...a: unknown[]) => mockResolve(...a),
}))

function Harness({ onPick, onSubmit, mode }: { onPick?: (p: AddressPick) => void; onSubmit?: () => void; mode?: 'street' | 'full' }) {
  const [v, setV] = React.useState('')
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit?.()
      }}
    >
      <label htmlFor="a">Street</label>
      <AddressAutocomplete id="a" value={v} onChange={setV} onPick={onPick} mode={mode} />
      <button type="submit">Save</button>
    </form>
  )
}

const flush = async () => {
  await act(async () => {
    jest.advanceTimersByTime(300)
  })
}

beforeEach(() => {
  jest.useFakeTimers()
  mockKey.mockReturnValue('key')
  mockLoad.mockResolvedValue(undefined)
  mockFetch.mockReset()
  mockResolve.mockReset()
})
afterEach(() => jest.useRealTimers())

const SUG = [{ id: 'p1', main: '123 Main St', secondary: 'Concord, NC', text: '123 Main St, Concord, NC, USA', _raw: {} }]
const PICK = { street: '123 Main St', unit: '', city: 'Concord', state: 'NC', zip: '28025', zip4: '', formatted: '123 Main St, Concord, NC 28025', lat: 35.4, lng: -80.6 }

describe('AddressAutocomplete', () => {
  it('fills the form from a tapped suggestion', async () => {
    mockFetch.mockResolvedValue(SUG)
    mockResolve.mockResolvedValue(PICK)
    const onPick = jest.fn()
    render(<Harness onPick={onPick} />)
    const input = screen.getByLabelText('Street')
    fireEvent.change(input, { target: { value: '123 Main' } })
    await flush()
    const opt = await screen.findByRole('option', { name: /123 Main St/ })
    expect(opt.className).toContain('min-h-tap')
    fireEvent.click(opt)
    await waitFor(() => expect(onPick).toHaveBeenCalled())
    expect(onPick.mock.calls[0][0]).toMatchObject({ line: '123 Main St', city: 'Concord', state: 'NC', zip: '28025', lat: 35.4 })
    expect((input as HTMLInputElement).value).toBe('123 Main St')
  })

  it('arrow keys + Enter pick; Enter with nothing highlighted still submits the form', async () => {
    mockFetch.mockResolvedValue(SUG)
    mockResolve.mockResolvedValue(PICK)
    const onPick = jest.fn()
    const onSubmit = jest.fn()
    render(<Harness onPick={onPick} onSubmit={onSubmit} />)
    const input = screen.getByLabelText('Street')
    fireEvent.change(input, { target: { value: '123 Main' } })
    await flush()
    await screen.findByRole('listbox')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onPick).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(input.getAttribute('aria-activedescendant')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(onPick).toHaveBeenCalled())
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    expect(onSubmit).toHaveBeenCalled()
  })

  it('full mode puts Google’s one-line address in the box', async () => {
    mockFetch.mockResolvedValue(SUG)
    mockResolve.mockResolvedValue(PICK)
    render(<Harness mode="full" />)
    const input = screen.getByLabelText('Street') as HTMLInputElement
    fireEvent.change(input, { target: { value: '123 Main' } })
    await flush()
    fireEvent.click(await screen.findByRole('option'))
    await waitFor(() => expect(input.value).toBe('123 Main St, Concord, NC 28025'))
  })

  it('is a plain input with no map key: types, never asks Google, submits', async () => {
    mockKey.mockReturnValue(undefined)
    const onSubmit = jest.fn()
    render(<Harness onSubmit={onSubmit} />)
    const input = screen.getByLabelText('Street') as HTMLInputElement
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'Lot 14 Brigstock' } })
    await flush()
    expect(input.value).toBe('Lot 14 Brigstock')
    expect(mockLoad).not.toHaveBeenCalled()
    expect(mockFetch).not.toHaveBeenCalled()
    expect(screen.queryByRole('listbox')).toBeNull()
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    expect(onSubmit).toHaveBeenCalled()
  })

  it('stays a working plain input when Google fails to load or answer', async () => {
    mockLoad.mockRejectedValue(new Error('Failed to load Google Maps'))
    mockFetch.mockRejectedValue(new Error('not available'))
    const onSubmit = jest.fn()
    render(<Harness onSubmit={onSubmit} />)
    const input = screen.getByLabelText('Street') as HTMLInputElement
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '55 New Construction Rd' } })
    await flush()
    expect(input.value).toBe('55 New Construction Rd')
    expect(screen.queryByRole('listbox')).toBeNull()
    fireEvent.change(input, { target: { value: '55 New Construction Rd, Lot 3' } })
    await flush()
    expect(input.value).toBe('55 New Construction Rd, Lot 3')
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    expect(onSubmit).toHaveBeenCalled()
  })

  it('keeps exactly what was typed when the detail lookup fails', async () => {
    mockFetch.mockResolvedValue(SUG)
    mockResolve.mockRejectedValue(new Error('x'))
    render(<Harness />)
    const input = screen.getByLabelText('Street') as HTMLInputElement
    fireEvent.change(input, { target: { value: '123 Main' } })
    await flush()
    fireEvent.click(await screen.findByRole('option'))
    await act(async () => {})
    expect(input.value).toBe('123 Main')
  })

  it('does not search for fewer than four characters', async () => {
    render(<Harness />)
    fireEvent.change(screen.getByLabelText('Street'), { target: { value: '12' } })
    await flush()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('a road-only pick keeps the typed house number and typed unit (street mode)', async () => {
    mockFetch.mockResolvedValue(SUG)
    mockResolve.mockResolvedValue({ ...PICK, street: 'Brigstock Ln', formatted: 'Brigstock Ln, Concord, NC' , zip: ''})
    const onPick = jest.fn()
    render(<Harness onPick={onPick} />)
    const input = screen.getByLabelText('Street') as HTMLInputElement
    fireEvent.change(input, { target: { value: '77 Brigstock Apt 4' } })
    await flush()
    fireEvent.click(await screen.findByRole('option'))
    await waitFor(() => expect(onPick).toHaveBeenCalled())
    expect(input.value).toBe('77 Brigstock Ln')
    expect(onPick.mock.calls[0][0]).toMatchObject({ line: '77 Brigstock Ln', unit: 'Apt 4' })
  })

  it('full mode keeps the typed number, unit and ZIP when Google lacks them', async () => {
    mockFetch.mockResolvedValue(SUG)
    mockResolve.mockResolvedValue({ ...PICK, street: 'Brigstock Ln', zip: '', formatted: 'Brigstock Ln, Concord, NC' })
    render(<Harness mode="full" />)
    const input = screen.getByLabelText('Street') as HTMLInputElement
    fireEvent.change(input, { target: { value: '77 Brigstock Ln Apt 4, Concord NC 28027' } })
    await flush()
    fireEvent.click(await screen.findByRole('option'))
    await waitFor(() => expect(input.value).toContain('77 Brigstock Ln'))
    expect(input.value).toContain('Apt 4')
    expect(input.value).toContain('28027')
  })

  it('ignores a pick that resolves after the person kept typing', async () => {
    let done: (v: unknown) => void = () => {}
    mockFetch.mockResolvedValue(SUG)
    mockResolve.mockReturnValue(new Promise((r) => (done = r)))
    const onPick = jest.fn()
    render(<Harness onPick={onPick} />)
    const input = screen.getByLabelText('Street') as HTMLInputElement
    fireEvent.change(input, { target: { value: '123 Main' } })
    await flush()
    fireEvent.click(await screen.findByRole('option'))
    fireEvent.change(input, { target: { value: '123 Main St Unit' } })
    await act(async () => {
      done(PICK)
    })
    expect(onPick).not.toHaveBeenCalled()
    expect(input.value).toBe('123 Main St Unit')
  })

  it('holds Enter and submit while a pick is being read', async () => {
    let done: (v: unknown) => void = () => {}
    mockFetch.mockResolvedValue(SUG)
    mockResolve.mockReturnValue(new Promise((r) => (done = r)))
    const onSubmit = jest.fn()
    render(<Harness onSubmit={onSubmit} />)
    const input = screen.getByLabelText('Street') as HTMLInputElement
    fireEvent.change(input, { target: { value: '123 Main' } })
    await flush()
    fireEvent.click(await screen.findByRole('option'))
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    expect(onSubmit).not.toHaveBeenCalled()
    await act(async () => {
      done(PICK)
    })
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('a pending search does not reopen the list after a pick', async () => {
    mockFetch.mockResolvedValue(SUG)
    mockResolve.mockResolvedValue(PICK)
    render(<Harness />)
    const input = screen.getByLabelText('Street')
    fireEvent.change(input, { target: { value: '123 Main' } })
    await flush()
    const opt = await screen.findByRole('option')
    fireEvent.change(input, { target: { value: '123 Main S' } }) // schedules a search
    fireEvent.click(opt)
    mockFetch.mockClear()
    await flush()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('marks the input while the list is open (the dialog reads this for Escape)', async () => {
    mockFetch.mockResolvedValue(SUG)
    render(<Harness />)
    const input = screen.getByLabelText('Street')
    expect(input.hasAttribute('data-suggest-open')).toBe(false)
    fireEvent.change(input, { target: { value: '123 Main' } })
    await flush()
    await screen.findByRole('listbox')
    expect(input.getAttribute('data-suggest-open')).toBe('true')
  })

  it('a pick Google never answers stops holding the form after a few seconds and keeps the typed text', async () => {
    let late: (v: unknown) => void = () => {}
    mockFetch.mockResolvedValue(SUG)
    mockResolve.mockReturnValue(new Promise((r) => (late = r)))
    const onPick = jest.fn()
    const onSubmit = jest.fn()
    render(<Harness onPick={onPick} onSubmit={onSubmit} />)
    const input = screen.getByLabelText('Street') as HTMLInputElement
    fireEvent.change(input, { target: { value: '123 Main' } })
    await flush()
    fireEvent.click(await screen.findByRole('option'))
    expect(screen.getByRole('status').textContent).toContain('Reading address')
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    expect(onSubmit).not.toHaveBeenCalled()
    await act(async () => {
      jest.advanceTimersByTime(4600)
    })
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    await act(async () => {
      late(PICK)
    })
    expect(onPick).not.toHaveBeenCalled()
    expect(input.value).toBe('123 Main')
  })

  it('full mode with a street-less pick keeps the typed line and repeats no city / state / ZIP', async () => {
    mockFetch.mockResolvedValue(SUG)
    mockResolve.mockResolvedValue({ ...PICK, street: '' })
    render(<Harness mode="full" />)
    const input = screen.getByLabelText('Street') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'Lot 14, Concord NC 28027' } })
    await flush()
    fireEvent.click(await screen.findByRole('option'))
    await act(async () => {})
    expect(input.value).toBe('Lot 14, Concord NC 28027')
  })
})

describe('AddressAutocomplete inside a real dialog', () => {
  it('Escape closes the suggestion list and leaves the dialog open', async () => {
    const { Dialog, DialogContent } = await import('@/components/ui')
    mockFetch.mockResolvedValue(SUG)
    render(
      <Dialog open>
        <DialogContent title="Add property">
          <Harness />
        </DialogContent>
      </Dialog>
    )
    const input = screen.getByLabelText('Street')
    fireEvent.change(input, { target: { value: '123 Main' } })
    await flush()
    await screen.findByRole('listbox')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(screen.queryByRole('dialog')).not.toBeNull()
  })
})
