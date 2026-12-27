import { FileText, MapPin } from 'lucide-react'

import ContactLine from '@/components/customer-file/ContactLine'
import { FileContactButtons } from '@/components/customer-file/FileActions'
import { Button } from '@/components/ui/button'
import type { CustomerDocument } from '@/lib/customer-documents'
import { describeLastContact, type LastContact } from '@/lib/customer-last-contact'
import type { FileMoney } from '@/lib/customer-file/records'
import { formatMoney } from '@/lib/format'
import { propertyDisplayName, type Property } from '@/lib/properties'

const CARD = 'rounded-card border border-surface-line bg-surface p-4 shadow-card'
const H = 'text-ui-lg font-semibold text-ink'

/** How to reach them. The phone and email values are on the computer only: the buttons are the phone's one copy. */
export function ContactCard({ customer, dealId, surface, mapsAddress, canEdit, lastContact }: { customer: { id: string; name: string | null; phone: string | null; email: string | null; address_text: string | null }; dealId: string; surface: 'job' | 'overview'; mapsAddress: string | null; canEdit: boolean; lastContact?: LastContact | null }) {
  return (
    <section aria-label="Contact" data-testid="contact-card" className={CARD}>
      <h2 className={`sr-only lg:not-sr-only ${H}`}>Contact</h2>
      <div className="hidden lg:block"><ContactLine customerId={customer.id} phone={customer.phone} email={customer.email} canEdit={canEdit} /></div>
      <div className="flex flex-wrap items-center gap-2 lg:mt-2">
        <FileContactButtons customer={customer} dealId={dealId} surface={surface} />
        {mapsAddress ? (
          <Button asChild variant="secondary" size="sm">
            <a href={`https://maps.google.com/?q=${encodeURIComponent(mapsAddress)}`} target="_blank" rel="noopener noreferrer"><MapPin aria-hidden="true" className="mr-1 h-4 w-4" strokeWidth={1.75} />Directions</a>
          </Button>
        ) : null}
      </div>
      {lastContact !== undefined ? <p className="mt-2 text-ui-sm font-semibold text-ink">Last contact: {describeLastContact(lastContact)}</p> : null}
    </section>
  )
}

/** Total, paid, owed. Rendered only for someone who may see job billing: nobody else gets a card at all. */
export function MoneyCard({ money, failed }: { money: FileMoney | null; failed: boolean }) {
  if (!money) return failed ? <section aria-label="Money" className={CARD}><h2 className={H}>Money</h2><p role="alert" className="mt-1 text-ui-base text-ink">Couldn’t load the money. Refresh to try again.</p></section> : null
  if (money.jobs === 0 && money.unpriced === 0) return null
  const cell = (label: string, cents: number, strong = false) => (
    <div className={strong ? 'col-span-2' : ''}>
      <dt className="text-ui-sm text-ink">{label}</dt>
      <dd className={`tabular-nums text-ink ${strong ? 'text-ui-xl font-bold' : 'text-ui-base font-semibold'}`}>{formatMoney(cents / 100)}</dd>
    </div>
  )
  return (
    <section aria-label="Money" data-testid="money-card" className={CARD}>
      <h2 className={H}>Money</h2>
      {money.jobs > 0 ? (
        <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-2">
          {cell('Owed', money.owedCents, true)}
          {cell('Paid', money.paidCents)}
          {cell('Total', money.totalCents)}
        </dl>
      ) : (
        <p className="mt-1 text-ui-base text-ink">{money.paidCents > 0 ? `${formatMoney(money.paidCents / 100)} paid. ` : ''}No sale amount yet.</p>
      )}
      {money.jobs > 0 && money.unpriced > 0 ? <p className="mt-1 text-ui-sm text-ink">{money.unpriced} {money.unpriced === 1 ? 'job has' : 'jobs have'} no sale amount yet.</p> : null}
    </section>
  )
}

/** The property, its gate code and notes. `add` is the existing "+ Add property" / "New deal" buttons. */
export function PropertyCard({ properties, add }: { properties: Property[]; add: React.ReactNode }) {
  const live = properties.filter((p) => p.active)
  const noted = live.filter((p) => p.access_notes || p.notes)
  if (!add && live.length === 0) return null
  return (
    <section aria-label="Property" data-testid="property-card" className={CARD}>
      <h2 className={H}>{live.length > 1 ? `Properties (${live.length})` : 'Property'}</h2>
      {noted.slice(0, 3).map((p) => (
        <div key={p.id} className="mt-1 break-words text-ui-base text-ink">
          {live.length > 1 ? <p className="font-semibold">{propertyDisplayName(p)}</p> : null}
          {p.access_notes ? <p><span className="font-semibold">Access:</span> {p.access_notes}</p> : null}
          {p.notes ? <p>{p.notes}</p> : null}
        </div>
      ))}
      {add ? <div className="mt-1">{add}</div> : null}
    </section>
  )
}

export function PeopleCard({ closerWord, closer, setter }: { closerWord: string; closer: string | null; setter: string | null }) {
  if (!closer && !setter) return null
  return (
    <section aria-label="People" className={CARD}>
      <h2 className={H}>People</h2>
      <dl className="mt-1 grid grid-cols-[6rem_1fr] gap-y-1 text-ui-base text-ink">
        {closer ? (<><dt>{closerWord}</dt><dd className="font-semibold">{closer}</dd></>) : null}
        {setter ? (<><dt>Set by</dt><dd className="font-semibold">{setter}</dd></>) : null}
      </dl>
    </section>
  )
}

/** The customer's newest documents, pictures as small thumbnails; the Files section holds the rest. */
export function FilesCard({ customerId, docs, allHref }: { customerId: string; docs: CustomerDocument[]; allHref: string }) {
  if (!docs.length) return null
  return (
    <section aria-label="Files" data-testid="files-card" className={CARD}>
      <h2 className={H}>Files ({docs.length})</h2>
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
      <a href={allHref} className="inline-flex min-h-tap items-center text-ui-sm font-semibold text-brand-800 underline">All files</a>
    </section>
  )
}
