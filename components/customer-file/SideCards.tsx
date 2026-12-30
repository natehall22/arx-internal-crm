import { FileText } from 'lucide-react'

import { Card, CardTitle } from '@/components/ui/card'
import type { CustomerDocument } from '@/lib/customer-documents'
import type { FileMoney } from '@/lib/customer-file/records'
import { formatCents, formatMoney } from '@/lib/format'
import { propertyDisplayName, type Property } from '@/lib/properties'

const CARD = 'p-4 sm:p-5'
/** The money card is its own cell of the file's grid: first on a phone when it shows there at all. */
const MONEY = `${CARD} min-w-0 max-lg:order-first`

/** Total, paid, owed. Rendered only for someone who may see job billing: nobody else gets a card at all. */
export function MoneyCard({ money, failed, title = 'Money' }: { title?: string; money: FileMoney | null; failed: boolean }) {
  if (!money) return failed ? <Card role="region" aria-label="Money" className={MONEY}><CardTitle>Money</CardTitle><p role="alert" className="mt-1 text-ui-base text-ink">Couldn’t load the money. Refresh to try again.</p></Card> : null
  if (money.jobs === 0 && money.unpriced === 0 && money.invoices === 0) return null
  const cell = (label: string, cents: number, strong = false) => (
    <div className={strong ? 'col-span-2' : ''}>
      <dt className="text-ui-sm text-ink">{label}</dt>
      <dd className={`tabular-nums text-ink ${strong ? 'text-ui-xl font-bold' : 'text-ui-base font-semibold'}`}>{formatMoney(cents / 100)}</dd>
    </div>
  )
  return (
    // On a phone the header's line says it (OwedButton), so the tall card is not repeated.
    <Card role="region" aria-label="Money" data-testid="money-card" className={`${MONEY} ${money.jobs > 0 || money.invoices > 0 ? 'max-lg:hidden' : ''}`}>
      <CardTitle>{title}</CardTitle>
      {money.jobs > 0 || money.invoices > 0 ? (
        <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-2">
          {cell('Owed', money.owedCents, true)}
          {cell('Paid', money.paidCents)}
          {cell('Total', money.totalCents)}
        </dl>
      ) : (
        <p className="mt-1 text-ui-base text-ink">{money.paidCents > 0 ? `${formatMoney(money.paidCents / 100)} paid. ` : ''}No sale amount yet.</p>
      )}
      {money.closedShortCents > 0 ? <p className="mt-1 text-ui-sm text-ink">Closed with {formatCents(money.closedShortCents)} not collected</p> : null}
      {money.jobs > 0 && money.unpriced > 0 ? <p className="mt-1 text-ui-sm text-ink">{money.unpriced} {money.unpriced === 1 ? 'job has' : 'jobs have'} no sale amount yet.</p> : null}
    </Card>
  )
}

/** The property, its gate code and notes. `add` is the existing "+ Add property" / "New deal" buttons. */
export function PropertyCard({ properties, add }: { properties: Property[]; add: React.ReactNode }) {
  const live = properties.filter((p) => p.active)
  const noted = live.filter((p) => p.access_notes || p.notes)
  if (!add && live.length === 0) return null
  return (
    <Card role="region" aria-label="Property" data-testid="property-card" className={CARD}>
      <CardTitle>{live.length > 1 ? `Properties (${live.length})` : 'Property'}</CardTitle>
      {noted.slice(0, 3).map((p) => (
        <div key={p.id} className="mt-1 break-words text-ui-base text-ink">
          {live.length > 1 ? <p className="font-semibold">{propertyDisplayName(p)}</p> : null}
          {p.access_notes ? <p><span className="font-semibold">Access:</span> {p.access_notes}</p> : null}
          {p.notes ? <p>{p.notes}</p> : null}
        </div>
      ))}
      {add ? <div className="mt-1">{add}</div> : null}
    </Card>
  )
}

export function PeopleCard({ closerWord, closer, setter }: { closerWord: string; closer: string | null; setter: string | null }) {
  if (!closer && !setter) return null
  return (
    <Card role="region" aria-label="People" className={CARD}>
      <CardTitle>People</CardTitle>
      <dl className="mt-1 grid grid-cols-[6rem_1fr] gap-y-1 text-ui-base text-ink">
        {closer ? (<><dt>{closerWord}</dt><dd className="font-semibold">{closer}</dd></>) : null}
        {setter ? (<><dt>Set by</dt><dd className="font-semibold">{setter}</dd></>) : null}
      </dl>
    </Card>
  )
}

/** The customer's newest documents, pictures as small thumbnails; the Files section holds the rest. */
export function FilesCard({ customerId, docs, allHref }: { customerId: string; docs: CustomerDocument[]; allHref: string }) {
  if (!docs.length) return null
  return (
    <Card role="region" aria-label="Files" data-testid="files-card" data-tint="none" className={CARD}>
      <CardTitle>Files ({docs.length})</CardTitle>
      <ul className="mt-1 space-y-1">
        {docs.slice(0, 4).map((d) => {
          const href = `/api/customers/${customerId}/documents/${d.id}/download`
          return (
            <li key={d.id}>
              <a href={href} className="flex min-h-tap items-center gap-2 text-ui-base text-ink">
                {d.mime_type?.startsWith('image/') ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={href} alt="" loading="lazy" width={44} height={44} className="h-11 w-11 shrink-0 rounded-ui border border-surface-line object-cover" />
                ) : (
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-ui border border-surface-line"><FileText aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} /></span>
                )}
                <span className="min-w-0 break-words underline underline-offset-2">{d.title || d.filename}</span>
              </a>
            </li>
          )
        })}
      </ul>
      <a href={allHref} className="inline-flex min-h-tap items-center text-ui-sm font-semibold text-ink underline">All files</a>
    </Card>
  )
}
