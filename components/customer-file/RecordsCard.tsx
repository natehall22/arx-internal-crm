import Link from 'next/link'
import { ChevronRight } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Badge, StatusPill } from '@/components/ui'
import { Card, CardTitle } from '@/components/ui/card'
import { cn } from '@/lib/cn'
import { alertClass } from '@/lib/color-code'
import type { FileRecord } from '@/lib/customer-file/records'
import { formatDate, formatMoney } from '@/lib/format'
import { ymdInZone } from '@/lib/timezone'

const SHOWN = 8

/**
 * The one list: quotes, agreements, jobs and invoices as matching rows. The CARD's width picks the layout (the app menu
 * takes 240px of a computer screen): from 44rem a table-like line with its button, below that two lines and the whole row opens it.
 */
export default function RecordsCard({ rows, zone, empty, onOpenInvoice, actions }: { rows: FileRecord[]; zone: string; empty: string; /** An invoice row opens in the invoice window. */ onOpenInvoice?: (id: string) => void; /** A row's own buttons (Mark paid, Email), for the rows that have them. */ actions?: (r: FileRecord) => React.ReactNode }) {
  const day = (v: string | null) => (v ? formatDate(v.length > 10 ? ymdInZone(new Date(v), zone) : v) : '')
  const row = (r: FileRecord) => {
    const label = `${r.action}: ${r.type} ${r.number}`
    const extra = actions?.(r)
    return (
      <li key={r.key} data-testid="record-row" className="border-surface-line">
        <div className="relative grid min-h-14 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1 px-4 py-2 content-center [@container(min-width:44rem)]:grid-cols-[minmax(0,1fr)_10.5rem_6.5rem_4.5rem]">
          <span className="col-start-1 row-start-1 min-w-0 break-words text-ui-base text-ink [@container(min-width:44rem)]:col-auto [@container(min-width:44rem)]:row-auto">
            <span className="font-semibold">{r.type}</span>
            {r.number ? <span className="ml-2 tabular-nums [overflow-wrap:anywhere]">{r.number}</span> : null}
            {r.otherDeal ? <span className="ml-2 whitespace-nowrap rounded-ui border border-surface-line px-1.5 text-ui-sm">Other deal</span> : null}
          </span>
          <span data-record-date className={`col-start-1 row-start-2 min-w-0 text-ui-sm text-ink ${r.due ? 'font-semibold' : ''}`}>{/* "Sent Nov 3, 2026" never breaks mid-phrase; a note may go under it. */}<span className="whitespace-nowrap">{r.due ?? (r.date ? `${r.dateWord} ${day(r.date)}` : '')}</span>{r.note && !r.due ? <> · <span className="whitespace-nowrap">{r.note}</span></> : null}</span>
          <span className="col-start-2 row-start-2 justify-self-end [@container(min-width:44rem)]:row-span-2 [@container(min-width:44rem)]:row-start-1 [@container(min-width:44rem)]:justify-self-start">{r.late ? <Badge className={cn('whitespace-nowrap', alertClass('problem').pill)}>{r.late}</Badge> : <StatusPill domain={r.status.domain} value={r.status.value} label={r.status.label} className="whitespace-nowrap" />}</span>
          <span className="col-start-2 row-start-1 justify-self-end text-ui-base font-semibold tabular-nums text-ink [@container(min-width:44rem)]:col-start-3 [@container(min-width:44rem)]:row-span-2">{r.amount != null ? formatMoney(r.amount) : ''}</span>
          <ChevronRight aria-hidden="true" className="col-start-3 row-span-2 row-start-1 h-5 w-5 text-ink [@container(min-width:44rem)]:hidden" strokeWidth={1.75} />
          <span className="[@container(max-width:43.99rem)]:absolute [@container(max-width:43.99rem)]:inset-0 [@container(max-width:43.99rem)]:opacity-0 [@container(min-width:44rem)]:col-start-4 [@container(min-width:44rem)]:row-span-2 [@container(min-width:44rem)]:row-start-1 [@container(min-width:44rem)]:justify-self-end">
            <Button asChild variant="secondary" size="sm" className="[@container(max-width:43.99rem)]:h-full [@container(max-width:43.99rem)]:w-full">
              {r.invoiceId && onOpenInvoice ? <button type="button" onClick={() => onOpenInvoice(r.invoiceId!)} aria-label={label}>{r.action}</button> : r.newTab ? <a href={r.href} target="_blank" rel="noreferrer" aria-label={label}>{r.action}</a> : <Link href={r.href} aria-label={label}>{r.action}</Link>}
            </Button>
          </span>
        </div>
        {extra ? <div className="flex flex-wrap justify-end gap-2 px-4 pb-2">{extra}</div> : null}
      </li>
    )
  }
  return (
    <Card role="region" aria-label="Records" data-testid="file-records" data-tint="none" className="overflow-hidden [container-type:inline-size]">
      <div className="flex min-h-tap items-center justify-between gap-3 px-4 py-2">
        <CardTitle>Records{rows.length ? ` (${rows.length})` : ''}</CardTitle>
      </div>
      {rows.length === 0 ? (
        <p className="border-t border-surface-line px-4 py-3 text-ui-base text-ink">{empty}</p>
      ) : (
        <>
          <ul className="divide-y divide-surface-line border-t border-surface-line">{rows.slice(0, SHOWN).map(row)}</ul>
          {rows.length > SHOWN ? (
            <details className="border-t border-surface-line">
              <summary className="flex min-h-tap cursor-pointer items-center px-4 text-ui-sm font-semibold text-ink">Show {rows.length - SHOWN} more</summary>
              <ul className="divide-y divide-surface-line border-t border-surface-line">{rows.slice(SHOWN).map(row)}</ul>
            </details>
          ) : null}
        </>
      )}
    </Card>
  )
}
