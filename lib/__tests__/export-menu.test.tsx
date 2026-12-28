import { fireEvent, render, screen } from '@testing-library/react'

import { ExportMenu } from '@/components/ui/export-menu'

const sheet = () => ({ file: 'a', title: 'A', columns: [{ label: 'Name' }], rows: [['x']] })
const open = () => fireEvent.click(screen.getByRole('button', { name: 'Export' }))
beforeAll(() => { window.matchMedia = window.matchMedia ?? (((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never) })

it('offers Excel, CSV and Print; Save / email only where the page has it', () => {
  render(<ExportMenu sheet={sheet} />)
  open()
  for (const name of ['Excel', 'CSV', 'Print']) expect(screen.getByRole('button', { name })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Save / email…' })).toBeNull()
})

it('a person who may not export gets no file', () => {
  render(<ExportMenu canExport={false} sheet={sheet} excel="/x" email={() => {}} />)
  open()
  expect(screen.queryByText('Excel')).toBeNull()
  expect(screen.queryByText('CSV')).toBeNull()
  expect(screen.getByRole('button', { name: 'Print' })).toBeTruthy()
})
