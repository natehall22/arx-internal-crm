/** @jest-environment jsdom */
import * as React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'

import { DataTable, type TableFilter } from '@/components/ui/data-table'

jest.mock('next/link', () => ({ __esModule: true, default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }))

type Row = { id: string; name: string; group: string }
const rows: Row[] = [{ id: '1', name: 'Alpha', group: 'open' }, { id: '2', name: 'Beta', group: 'done' }]
const filters: TableFilter<Row>[] = [
  { key: 'group', label: 'Stage', hidden: true, options: [{ value: 'open', label: 'Open' }, { value: 'done', label: 'Done' }], accessor: (r) => r.group },
]
const columns = [{ accessorKey: 'name', header: 'Name' }]

describe('hidden filter chip', () => {
  it('an active hidden filter shows as a removable chip; removing it brings the rows back', () => {
    render(<DataTable<Row> columns={columns as never} data={rows} tableKey="t" getRowId={(r) => r.id} filters={filters} initialFilters={{ group: 'open' }} />)
    expect(screen.getAllByText('Alpha').length).toBeGreaterThan(0)
    expect(screen.queryAllByText('Beta')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Remove filter Stage' }))
    expect(screen.getAllByText('Beta').length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Remove filter Stage' })).toBeNull()
  })
  it('no chip while nothing is chosen', () => {
    render(<DataTable<Row> columns={columns as never} data={rows} tableKey="t" getRowId={(r) => r.id} filters={filters} />)
    expect(screen.queryByRole('button', { name: 'Remove filter Stage' })).toBeNull()
  })
  it('no chip when the built-in view being shown already says that filter', async () => {
    render(<DataTable<Row> columns={columns as never} data={rows} tableKey="t" getRowId={(r) => r.id} filters={filters} systemViews={[{ id: 'sys:open', name: 'Open', state: { sorting: [], search: '', filters: { group: 'open' } } }] as never} defaultViewId="sys:open" viewStore={{ list: async () => [], save: async () => ({}) as never, remove: async () => undefined } as never} />)
    await screen.findAllByText('Alpha')
    expect(screen.queryByRole('button', { name: 'Remove filter Stage' })).toBeNull()
  })
})
