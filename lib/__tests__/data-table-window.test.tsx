/**
 * @jest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import { DataTable, ROW_WINDOW } from '@/components/ui/data-table'

type Row = { id: string; name: string }
const rows: Row[] = Array.from({ length: 250 }, (_, i) => ({ id: String(i), name: `Row ${i}` }))
const columns = [{ accessorKey: 'name', header: 'Name' }]
const bodyRows = () => document.querySelectorAll('tbody tr').length

function phone(narrow: boolean) {
  window.matchMedia = ((q: string) => ({ matches: narrow, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
}

afterEach(() => {
  delete (window as any).matchMedia
  window.history.replaceState(null, '', '/')
})

test('a long list draws a window of rows, in one layout, and reaches the rest', () => {
  phone(false)
  render(<DataTable columns={columns} data={rows} />)
  expect(bodyRows()).toBe(ROW_WINDOW)
  expect(document.querySelector('ul')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show 100 more of 250' }))
  fireEvent.click(screen.getByRole('button', { name: 'Show 50 more of 250' }))
  expect(bodyRows()).toBe(250)
  expect(screen.queryByRole('button', { name: /^Show \d+ more/ })).toBeNull()
})

test('on a phone only the phone rows are drawn', () => {
  phone(true)
  render(<DataTable columns={columns} data={rows} />)
  expect(document.querySelector('table')).toBeNull()
  expect(document.querySelectorAll('ul > li')).toHaveLength(ROW_WINDOW)
})

test('search reaches a row past the window', () => {
  phone(false)
  render(<DataTable columns={columns} data={rows} />)
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Row 249' } })
  expect(bodyRows()).toBe(1)
})

test('a "Fix it" link draws its row even past the window', () => {
  phone(false)
  window.history.replaceState(null, '', '/x?fix=row&row=a&at=quote%3A240')
  render(<DataTable columns={columns} data={rows} rowFix={(r) => `quote:${r.id}`} />)
  expect(document.querySelector('[data-fix="quote:240"]')).not.toBeNull()
  expect(bodyRows()).toBe(ROW_WINDOW + 1)
})

test('the page\'s own buttons stay when there is nothing to list, and are not filters', () => {
  render(<DataTable columns={columns} data={[] as Row[]} toolbar={<button>Bill finished jobs</button>} />)
  expect(screen.getByRole('button', { name: 'Bill finished jobs' })).toBeInTheDocument()
  expect(screen.queryByRole('searchbox')).toBeNull()
})

test('with rows, a page button sits outside the phone\'s Filters sheet', () => {
  render(<DataTable columns={columns} data={rows.slice(0, 3)} toolbar={<button>Bill finished jobs</button>} />)
  const button = screen.getByRole('button', { name: 'Bill finished jobs' })
  expect(button.closest('.sm\\:contents')).toBeNull()
  expect(button.closest('.hidden')).toBeNull()
})
