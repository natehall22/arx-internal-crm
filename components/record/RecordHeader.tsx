import { ExternalLink } from 'lucide-react'

import BackLink from '@/components/BackLink'
import { Card } from '@/components/ui/card'

/**
 * THE top card of a record page (Customer File and Lead page; the Job page's shape): who, where, how to reach them,
 * where it stands, the one next step, the facts. Callers pass only what the viewer may see and do.
 */
export default function RecordHeader({
  back,
  badges,
  name,
  address,
  meta,
  actions,
  dataFix,
  smallActions = false,
  children,
}: {
  back?: { href: string; label: string }
  /** Status pill and record number, above the name. */
  badges?: React.ReactNode
  name: string
  address?: string | null
  /** Short lines under the address (phone, email, last contact, add property). */
  meta?: React.ReactNode
  /** Call / Text / Email and More. */
  actions?: React.ReactNode
  dataFix?: string
  /** The actions are one small button (More): on a phone it sits beside the name instead of taking a row. */
  smallActions?: boolean
  /** Progress, next step, facts, alerts. */
  children?: React.ReactNode
}) {
  return (
    <div className="mx-auto max-w-7xl px-4 pt-3 sm:pt-4">
      <Card className="flex flex-col gap-3 p-4 sm:p-5 lg:gap-2 lg:py-4" data-testid="record-header">
        {/* Phone order: who and where, then Call / Text / Email, then the small lines. From lg the buttons sit top right. */}
        <div className={`grid gap-x-6 gap-y-2 lg:grid-cols-[minmax(0,1fr)_auto] ${smallActions ? 'grid-cols-[minmax(0,1fr)_auto]' : 'grid-cols-1'}`} data-fix={dataFix}>
          <div className="min-w-0">
            {/* Back shares the status row: a row of its own pushed the page's content down. */}
            {badges || back ? <div className="mb-1 flex flex-wrap items-center gap-2">{back ? <BackLink href={back.href} label={back.label} className="-my-2 mr-2" /> : null}{badges}</div> : null}
            <h1 className="look-h1 break-words text-ui-title text-ink">{name}</h1>
            {address ? (
              <a href={`https://maps.google.com/?q=${encodeURIComponent(address)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-tap items-center gap-1.5 break-words text-ui-base text-ink underline underline-offset-2">
                <span className="min-w-0 break-words">{address}</span>
                <ExternalLink aria-hidden="true" className="h-4 w-4 shrink-0" strokeWidth={1.75} />
              </a>
            ) : null}
          </div>
          {actions ? <div className={`min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:justify-self-end ${smallActions ? 'col-start-2 row-start-1 self-end' : ''}`}>{actions}</div> : null}
          {meta ? <div className={`min-w-0 space-y-2 ${smallActions ? 'col-span-2 lg:col-span-1 ' : ''}lg:col-start-1 lg:flex lg:flex-wrap lg:items-center lg:gap-x-4 lg:gap-y-2 lg:space-y-0`}>{meta}</div> : null}
        </div>
        {children}
      </Card>
    </div>
  )
}

/** The facts row under a record header: two across on a phone, up to four or five from lg. */
export function RecordFacts({ children }: { children: React.ReactNode }) {
  return <div className="grid grid-cols-2 gap-3 lg:grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] max-lg:[&>:last-child:nth-child(odd)]:col-span-2">{children}</div>
}
