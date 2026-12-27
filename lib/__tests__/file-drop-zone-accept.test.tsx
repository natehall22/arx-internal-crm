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
