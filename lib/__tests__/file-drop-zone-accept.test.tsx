/** A drop obeys the same `accept` as the picker, and says so when it turns a file away. */
import { fireEvent, render, screen } from '@testing-library/react'

import { accepts, FileDropZone } from '@/components/ui/file-drop-zone'

const file = (name: string, type: string) => new File(['x'], name, { type })

it('reads extensions, exact types and families; no list takes anything', () => {
  expect(accepts('.csv,text/csv', file('a.CSV', ''))).toBe(true)
  expect(accepts('image/*', file('a.jpg', 'image/jpeg'))).toBe(true)
  expect(accepts('image/*', file('roof.heic', ''))).toBe(true)
  expect(accepts('application/pdf,.pdf', file('a.docx', 'application/msword'))).toBe(false)
  expect(accepts(undefined, file('a.exe', ''))).toBe(true)
})

it('hands over only what is allowed and names what was refused', () => {
  const onFiles = jest.fn()
  render(<FileDropZone accept=".csv" onFiles={onFiles} label="Drop" />)
  fireEvent.drop(screen.getByRole('button', { name: 'Drop' }), { dataTransfer: { files: [file('photo.png', 'image/png')] } })
  expect(onFiles).not.toHaveBeenCalled()
  expect(screen.getByRole('alert').textContent).toContain('photo.png')
  fireEvent.drop(screen.getByRole('button', { name: 'Drop' }), { dataTransfer: { files: [file('list.csv', 'text/csv')] } })
  expect(onFiles).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('matches like the picker when the type is blank or odd', () => {
  expect(accepts('image/jpeg,image/png', file('a.JPG', ''))).toBe(true)
  expect(accepts('image/*', file('a.heic', 'application/octet-stream'))).toBe(true)
  expect(accepts('.csv,text/csv', file('a.csv', 'application/vnd.ms-excel'))).toBe(true)
  expect(accepts('image/*', file('a.pdf', ''))).toBe(false)
})

it('a caller that converts pictures is handed an iPhone photo, typed or not, but still no PDF', () => {
  const onFiles = jest.fn()
  render(<FileDropZone converts accept="image/jpeg,image/png" onFiles={onFiles} label="Drop" />)
  for (const type of ['image/heic', '']) fireEvent.drop(screen.getByRole('button', { name: 'Drop' }), { dataTransfer: { files: [file('p.heic', type)] } })
  expect(onFiles).toHaveBeenCalledTimes(2)
  fireEvent.drop(screen.getByRole('button', { name: 'Drop' }), { dataTransfer: { files: [file('a.pdf', 'application/pdf')] } })
  expect(onFiles).toHaveBeenCalledTimes(2)
})

it('hands a file with no type and no extension to the caller, and counts the rest of the refused', () => {
  expect(accepts('application/pdf,.pdf', file('scan', ''))).toBe(true)
  const onFiles = jest.fn()
  render(<FileDropZone accept=".csv" onFiles={onFiles} label="Drop" />)
  fireEvent.drop(screen.getByRole('button', { name: 'Drop' }), { dataTransfer: { files: ['a.png', 'b.png', 'c.png'].map((n) => file(n, 'image/png')) } })
  expect(screen.getByRole('alert').textContent).toContain('a.png and 2 more')
})

it('a caller that lists its own refusals gets every dropped file', () => {
  const onFiles = jest.fn()
  render(<FileDropZone callerChecks accept=".csv" onFiles={onFiles} label="Drop" />)
  fireEvent.drop(screen.getByRole('button', { name: 'Drop' }), { dataTransfer: { files: [file('a.png', 'image/png')] } })
  expect(onFiles).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('alert')).toBeNull()
})
