'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ChevronRight } from 'lucide-react'

import InvoiceDetailModal from '@/components/ops/InvoiceDetailModal'
import { setJobHeader, useJobHeader } from '@/lib/customer-file/job-header'
import { fireInvoicesChanged } from '@/lib/customer-file/quick-events'
import type { HeaderMoney } from '@/lib/customer-file/records'
import { formatCents } from '@/lib/format'

const BOX = 'flex min-h-tap w-full items-center gap-2 rounded-ui border px-3 py-1 text-left text-ink lg:w-auto'

/**
 * What is owed, beside the next step (under the steps on a phone), opening the unpaid invoice. Rendered only when the
 * server sent money (the same gate as the money card). Nothing owed: a phone gets the one line in place of the card.
 */
export default function OwedButton({ money, href }: { money: HeaderMoney; /** With no unpaid invoice to open: a page this viewer can open, else null (plain text). */ href: string | null }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  // Under a job whose money strip shows this same figure, the strip is the one place it is said (and it opens the invoice).
  const openInvoice = useCallback(() => setOpen(true), [])
  useEffect(() => {
    setJobHeader({ owed: { cents: Math.max(0, money.owedCents), due: money.due, open: money.invoiceId ? openInvoice : null } })
    return () => setJobHeader({ owed: null })
  }, [money.owedCents, money.due, money.invoiceId, openInvoice])
  const strip = useJobHeader('stripCents')
  // Nothing owed: the phone's "Paid x of y" line says nothing the strip does not.
  const covered = strip !== null && (money.owedCents <= 0 || strip === money.owedCents)
  const short = money.closedShortCents > 0 ? <p className="text-ui-sm text-ink lg:hidden">Closed with {formatCents(money.closedShortCents)} not collected</p> : null
  // The job says its own "closed with ... not collected" under the strip.
  if (covered) return open && money.invoiceId ? <InvoiceDetailModal invoiceId={money.invoiceId} onClose={() => { setOpen(false); fireInvoicesChanged(); router.refresh() }} /> : null
  if (money.owedCents <= 0) {
    return (
      <div className="lg:hidden" data-testid="header-owed">
        <p className="text-ui-base font-semibold tabular-nums text-ink">Paid {formatCents(money.paidCents)} of {formatCents(money.totalCents)}</p>
        {short}
      </div>
    )
  }
  const text = (
    <>
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 lg:flex-col lg:items-start">
        <span className="text-ui-base font-bold tabular-nums">{money.label} {formatCents(money.owedCents)}</span>
        {money.due ? <span className="text-ui-sm font-semibold">{money.due}</span> : null}
      </span>
      {money.invoiceId || href ? <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0" strokeWidth={2} /> : null}
    </>
  )
  return (
    <div className="shrink-0" data-testid="header-owed">
      {money.invoiceId ? (
        <button type="button" className={`${BOX} border-ink`} onClick={() => setOpen(true)}>{text}</button>
      ) : href ? (
        <Link href={href} className={`${BOX} border-ink`}>{text}</Link>
      ) : (
        <div className={`${BOX} border-transparent px-0`}>{text}</div>
      )}
      {short}
      {open && money.invoiceId ? <InvoiceDetailModal invoiceId={money.invoiceId} onClose={() => { setOpen(false); fireInvoicesChanged(); router.refresh() }} /> : null}
    </div>
  )
}
