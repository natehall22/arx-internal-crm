/** @jest-environment jsdom */
import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'

import { Dialog, DialogContent } from '@/components/ui/dialog'

function Sheet({ showClose }: { showClose?: boolean }) {
  const [open, setOpen] = React.useState(true)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent title="Notes" showClose={showClose}>
        <p>body</p>
      </DialogContent>
    </Dialog>
  )
}

describe('full-screen sheets can be closed', () => {
  it('shows a Close button that closes the sheet', () => {
    render(<Sheet showClose />)
    fireEvent.click(screen.getByRole('button', { name: /Close/ }))
    expect(screen.queryByText('body')).toBeNull()
  })
  it('other dialogs are unchanged (no Close button unless asked)', () => {
    render(<Sheet />)
    expect(screen.queryByRole('button', { name: /Close/ })).toBeNull()
  })
  it('the phone Notes sheet asks for it', () => {
    const src = require('fs').readFileSync(require('path').join(process.cwd(), 'components/customer-file/NotesSheetButton.tsx'), 'utf8')
    expect(src).toMatch(/title="Notes" showClose/)
  })
})
