import Link from 'next/link'
import { ChevronRight } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { StatusPill } from '@/components/ui'
import { Card, CardTitle } from '@/components/ui/card'
import type { FileRecord } from '@/lib/customer-file/records'
import { formatDate, formatMoney } from '@/lib/format'
import { ymdInZone } from '@/lib/timezone'

const SHOWN = 8

/** The one list: quotes, agreements, jobs and invoices as matching rows. Phone: two lines per row; from sm a table-like line. */
export default function RecordsCard({ rows, zone, add, empty }: { rows: FileRecord[]; zone: string; /** "New quote", when it is not already the next step. */ add?: { href: string; label: string } | null; empty: string }) {
  const day = (v: string | null) => (v ? formatDate(v.length > 10 ? ymdInZone(new Date(v), zone) : v) : '')
  const row = (r: FileRecord) => (
    // Phone: two lines, the whole row opens it. From sm: a table-like line with its button.
    <li key={r.key} data-testid="record-row" className="relative grid min-h-14 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1 px-4 py-2 sm:grid-cols-[minmax(0,1fr)_11rem_8rem_6.5rem_4.5rem]">
      <span className="col-start-1 row-start-1 min-w-0 break-words text-ui-base text-ink sm:col-auto sm:row-auto">
        <span className="font-semibold">{r.type}</span>
        {r.number ? <span className="ml-2 whitespace-nowrap tabular-nums">{r.number}</span> : null}
        {r.thisDeal ? <span className="ml-2 whitespace-nowrap rounded-ui border border-ink px-1.5 text-ui-sm font-semibold">This deal</span> : null}
      </span>
      <span className="col-start-1 row-start-2 text-ui-sm text-ink sm:col-auto sm:row-auto">{r.date ? `${r.dateWord} ${day(r.date)}` : ''}</span>
      <span className="col-start-2 row-start-2 justify-self-end sm:col-auto sm:row-auto sm:justify-self-start"><StatusPill domain={r.status.domain} value={r.status.value} label={r.status.label} /></span>
      <span className="col-start-2 row-start-1 justify-self-end text-ui-base font-semibold tabular-nums text-ink sm:col-auto sm:row-auto">{r.amount != null ? formatMoney(r.amount) : ''}</span>
      <ChevronRight aria-hidden="true" className="col-start-3 row-span-2 row-start-1 h-5 w-5 text-ink sm:hidden" strokeWidth={1.75} />
      <span className="max-sm:absolute max-sm:inset-0 max-sm:opacity-0 sm:justify-self-end">
        <Button asChild variant="secondary" size="sm" className="max-sm:h-full max-sm:w-full">
          {r.newTab ? <a href={r.href} target="_blank" rel="noreferrer" aria-label={`${r.action}: ${r.type} ${r.number}`}>{r.action}</a> : <Link href={r.href} aria-label={`${r.action}: ${r.type} ${r.number}`}>{r.action}</Link>}
        </Button>
      </span>
    </li>
  )
  return (
    <Card role="region" aria-label="Records" data-testid="file-records" className="overflow-hidden">
      <div className="flex min-h-tap items-center justify-between gap-3 px-4 py-2">
        <CardTitle>Records{rows.length ? ` (${rows.length})` : ''}</CardTitle>
        {add ? <Button asChild variant="secondary" size="sm"><Link href={add.href}>{add.label}</Link></Button> : null}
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
