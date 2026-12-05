import * as React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'

import { Dialog, DialogContent } from '@/components/ui'

function Sheet({ expanded, address = true }: { expanded: boolean; address?: boolean }) {
  const [open, setOpen] = React.useState(true)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent title="Sheet">
        <input role="combobox" aria-expanded={expanded} data-suggest-open={address && expanded ? 'true' : undefined} aria-label="Street" />
      </DialogContent>
    </Dialog>
  )
}

describe('Escape inside a dialog', () => {
  it('only closes an open suggestion list, not the dialog', () => {
    render(<Sheet expanded />)
    fireEvent.keyDown(screen.getByLabelText('Street'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeNull()
  })
  it('GlobalSearch-style combobox (expanded, not an address box) still lets Escape close the dialog', () => {
    render(<Sheet expanded address={false} />)
    fireEvent.keyDown(screen.getByLabelText('Street'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('still closes the dialog when no list is open', () => {
    render(<Sheet expanded={false} />)
    fireEvent.keyDown(screen.getByLabelText('Street'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
