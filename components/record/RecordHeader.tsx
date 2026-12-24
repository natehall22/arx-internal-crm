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
  /** Progress, next step, facts, alerts. */
  children?: React.ReactNode
}) {
  return (
    <div className="mx-auto max-w-7xl px-4 pt-3 sm:pt-4">
      {back ? <BackLink href={back.href} label={back.label} /> : null}
      <Card className="flex flex-col gap-3 p-4 sm:p-5" data-testid="record-header">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between lg:gap-6" data-fix={dataFix}>
          <div className="min-w-0 flex-1">
            {badges ? <div className="mb-1 flex flex-wrap items-center gap-2">{badges}</div> : null}
            <h1 className="look-h1 break-words text-ui-title text-ink">{name}</h1>
            {address ? (
              <a href={`https://maps.google.com/?q=${encodeURIComponent(address)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-tap items-center gap-1.5 break-words text-ui-base text-ink underline underline-offset-2">
                <span className="min-w-0 break-words">{address}</span>
                <ExternalLink aria-hidden="true" className="h-4 w-4 shrink-0" strokeWidth={1.75} />
              </a>
            ) : null}
            {meta}
          </div>
          {actions ? <div className="shrink-0 lg:max-w-[50%]">{actions}</div> : null}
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
