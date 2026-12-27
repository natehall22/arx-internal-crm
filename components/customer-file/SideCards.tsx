import { FileText, MapPin } from 'lucide-react'

import { FileContactButtons } from '@/components/customer-file/FileActions'
import { Button } from '@/components/ui/button'
import { Card, CardTitle } from '@/components/ui/card'
import type { CustomerDocument } from '@/lib/customer-documents'
import { describeLastContact, type LastContact } from '@/lib/customer-last-contact'
import type { FileMoney } from '@/lib/customer-file/records'
import { formatMoney } from '@/lib/format'
import { propertyDisplayName, type Property } from '@/lib/properties'

const CARD = 'p-4 sm:p-5'

/** How to reach them. The number and email themselves sit on the header's address row (computer only). */
export function ContactCard({ customer, dealId, surface, mapsAddress, lastContact }: { customer: { id: string; name: string | null; phone: string | null; email: string | null; address_text: string | null }; dealId: string; surface: 'job' | 'overview'; mapsAddress: string | null; lastContact?: LastContact | null }) {
  return (
    <Card role="region" aria-label="Contact" data-testid="contact-card" className={CARD}>
      <CardTitle className="sr-only lg:not-sr-only">Contact</CardTitle>
      <div className="flex flex-wrap items-center gap-2 lg:mt-2">
        <FileContactButtons customer={customer} dealId={dealId} surface={surface} />
        {mapsAddress ? (
          <Button asChild variant="secondary" size="sm">
            <a href={`https://maps.google.com/?q=${encodeURIComponent(mapsAddress)}`} target="_blank" rel="noopener noreferrer"><MapPin aria-hidden="true" className="mr-1 h-4 w-4" strokeWidth={1.75} />Directions</a>
          </Button>
        ) : null}
      </div>
      {lastContact !== undefined ? <p className="mt-2 text-ui-sm font-semibold text-ink">Last contact: {describeLastContact(lastContact)}</p> : null}
    </Card>
  )
}

/** Total, paid, owed. Rendered only for someone who may see job billing: nobody else gets a card at all. */
export function MoneyCard({ money, failed, title = 'Money' }: { title?: string; money: FileMoney | null; failed: boolean }) {
  if (!money) return failed ? <Card role="region" aria-label="Money" className={CARD}><CardTitle>Money</CardTitle><p role="alert" className="mt-1 text-ui-base text-ink">Couldn’t load the money. Refresh to try again.</p></Card> : null
  if (money.jobs === 0 && money.unpriced === 0 && money.invoices === 0) return null
  const cell = (label: string, cents: number, strong = false) => (
    <div className={strong ? 'col-span-2' : ''}>
      <dt className="text-ui-sm text-ink">{label}</dt>
      <dd className={`tabular-nums text-ink ${strong ? 'text-ui-xl font-bold' : 'text-ui-base font-semibold'}`}>{formatMoney(cents / 100)}</dd>
    </div>
  )
  return (
    <Card role="region" aria-label="Money" data-testid="money-card" className={CARD}>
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
    <Card role="region" aria-label="Files" data-testid="files-card" className={CARD}>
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
