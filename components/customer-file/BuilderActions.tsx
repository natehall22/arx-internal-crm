'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import * as React from 'react'

import AddLotsSheet from '@/components/customer-file/AddLotsSheet'
import { Button } from '@/components/ui/button'
import { MoreMenu } from '@/components/ui/more-menu'
import { cn } from '@/lib/cn'
import { developmentAgreementHref } from '@/lib/development-agreements'
import { fireLotsChanged } from '@/lib/customer-file/quick-events'

type Lots = { developments: string[]; trades: Array<{ slug: string; label: string }>; canCreateJobs: boolean }

/**
 * A builder's main actions, in the header (and on the no-deal customer page): "Add lots" (the existing AddLotsSheet) and, while a
 * development has no agreement, "Send agreement" (the existing /signing/new flow; the server only passes `agreementsToSend` to a viewer
 * who passes the one Send-a-form gate). When the sheet finishes the Properties card reloads and the page refreshes.
 */
export default function BuilderActions({ customerId, lots, agreementsToSend, secondary = false, grow = true }: { customerId: string; lots: Lots; agreementsToSend: string[]; /** Sits beside another main button: Add lots is secondary and Send agreement is left to the card. */ secondary?: boolean; /** Add lots fills the row on a phone (header bar); false = natural width (page row). */ grow?: boolean }) {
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
      {secondary ? null : agreementsToSend.length === 1 ? (
        <Button asChild variant="secondary" className="shrink-0 whitespace-nowrap"><Link href={developmentAgreementHref(customerId, agreementsToSend[0])} data-testid="builder-send-agreement">Send agreement</Link></Button>
      ) : agreementsToSend.length > 1 ? (
        <MoreMenu label="Send agreement" items={agreementsToSend.map((d) => ({ key: d, label: d, href: developmentAgreementHref(customerId, d) }))} />
      ) : null}
      {open ? (
        <AddLotsSheet customerId={customerId} developments={lots.developments} trades={lots.trades} canCreateJobs={lots.canCreateJobs} onClose={done} onDone={(finished) => { dirty.current = true; if (finished) done() }} />
      ) : null}
    </>
  )
}
