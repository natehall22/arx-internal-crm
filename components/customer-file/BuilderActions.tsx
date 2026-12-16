'use client'

import { useRouter } from 'next/navigation'
import * as React from 'react'

import AddLotsSheet from '@/components/customer-file/AddLotsSheet'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/cn'
import { fireLotsChanged } from '@/lib/customer-file/quick-events'

type Lots = { developments: string[]; trades: Array<{ slug: string; label: string }>; canCreateJobs: boolean }

/**
 * A builder's main action in the deal file's header bar: "Add lots" (the existing AddLotsSheet). Sending a development agreement is per
 * development and lives on each development row of the Developments & lots card. When the sheet finishes the Properties card reloads and
 * the page refreshes.
 */
export default function BuilderActions({ customerId, lots, secondary = false, grow = true }: { customerId: string; lots: Lots; /** Sits beside another main button: Add lots is secondary. */ secondary?: boolean; /** Add lots fills the row on a phone (header bar); false = natural width. */ grow?: boolean }) {
  const router = useRouter()
  const [open, setOpen] = React.useState(false)
  const dirty = React.useRef(false)
  const done = () => {
    setOpen(false)
    if (dirty.current) {
      dirty.current = false
      fireLotsChanged()
      router.refresh()
    }
  }
  return (
    <>
      <Button variant={secondary ? 'secondary' : 'primary'} className={cn('whitespace-nowrap', grow && 'flex-1 lg:flex-none')} onClick={() => setOpen(true)} data-testid="builder-add-lots">Add lots</Button>
      {open ? (
        <AddLotsSheet customerId={customerId} developments={lots.developments} trades={lots.trades} canCreateJobs={lots.canCreateJobs} onClose={done} onDone={(finished) => { dirty.current = true; if (finished) done() }} />
      ) : null}
    </>
  )
}
