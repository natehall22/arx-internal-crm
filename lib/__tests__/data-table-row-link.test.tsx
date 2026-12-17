/** @jest-environment jsdom */
import * as React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'

import { DataTable, ROW_LINK_TD, ROW_LINK_TR } from '@/components/ui/data-table'

jest.mock('next/link', () => ({ __esModule: true, default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }))

type Row = { id: string; name: string; phone: string }
const rows: Row[] = [{ id: 'a1', name: 'Alpha', phone: '7045550100' }]
const onChip = jest.fn()
const columns = [
  { accessorKey: 'name', header: 'Name' },
  { id: 'phone', header: 'Phone', cell: (c: { row: { original: Row } }) => <a href={`tel:${c.row.original.phone}`}>Call</a> },
  { id: 'chip', header: 'Status', cell: () => <button type="button" onClick={onChip}>Chip</button> },
]
const mount = (href = true) => render(<DataTable<Row> columns={columns as never} data={rows} tableKey="t" getRowId={(r) => r.id} getRowHref={href ? (r) => `/leads/${r.id}` : undefined} />)

describe('whole-row link', () => {
  it('row action buttons are lifted above the overlay', () => {
    const onDel = jest.fn()
    render(<DataTable<Row> columns={columns as never} data={rows} tableKey="t" getRowId={(r) => r.id} getRowHref={(r) => `/p/${r.id}`} rowActions={() => <button type="button" onClick={onDel}>Delete</button>} />)
    const td = screen.getAllByText('Delete')[0].closest('td') as HTMLElement
    expect(td.className).toContain('[&_button]:z-10')
    fireEvent.click(screen.getAllByText('Delete')[0])
    expect(onDel).toHaveBeenCalledTimes(1)
  })
  it('first cell is a real link to the row destination, stretched over the row', () => {
    mount()
    const link = document.querySelector('tbody a[data-row-link]') as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe('/leads/a1')
    expect(link.className).toContain('after:absolute')
    expect(link.className).toContain('after:inset-0')
    const tr = link.closest('tr') as HTMLElement
    expect(tr.className).toContain(ROW_LINK_TR.split(' ')[0]) // relative
    expect(tr.className).toContain('cursor-pointer')
  })
  it('phone card is one link to the same destination', () => {
    mount()
    const card = document.querySelector('ul a[data-row-link]') as HTMLAnchorElement
    expect(card.getAttribute('href')).toBe('/leads/a1')
    expect(card.className).toContain('min-h-tap')
  })
  it('inner controls are lifted above the overlay and do not navigate', () => {
    mount()
    const td = screen.getAllByText('Chip')[0].closest('td') as HTMLElement
    expect(td.className).toContain('[&_button]:z-10')
    expect(td.className).toContain('[&_a:not([data-row-link])]:z-10')
    expect(ROW_LINK_TD).toContain('[&_select]:z-10')
    fireEvent.click(screen.getAllByText('Chip')[0])
    expect(onChip).toHaveBeenCalledTimes(1)
    const tel = screen.getAllByText('Call')[0] as HTMLAnchorElement
    expect(tel.getAttribute('href')).toBe('tel:7045550100')
    expect(tel.hasAttribute('data-row-link')).toBe(false)
  })
  it('without getRowHref the row is not clickable', () => {
    mount(false)
    expect(document.querySelector('a[data-row-link]')).toBeNull()
    expect((document.querySelector('tbody tr') as HTMLElement).className).not.toContain('cursor-pointer')
  })
})
