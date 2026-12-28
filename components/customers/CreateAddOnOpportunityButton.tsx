'use client'

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'

import { Button, Dialog, DialogContent, DialogFooter } from '@/components/ui'
import { buttonVariants } from '@/components/ui/button'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import PackageTile from '@/components/service-plans/PackageTile'
import { useQuotePackages } from '@/hooks/useQuotePackages'
import { quoteBuilderHref } from '@/lib/quotes/package-quote'
import { propertyDisplayName, type Property } from '@/lib/properties'

/** How long a successful tap keeps the guard armed while the page navigates away. */
const NAV_GRACE_MS = 5000

interface Props {
  customerId: string
  /** For the quote builder's customer line when a package is quoted. */
  customerName?: string | null
  /** In the Customer File header: the buttons sit in one wrapping row beside "+ Add property" instead of stacked at the right. */
  inline?: boolean
  /** The Customer File header lists "New deal" in its More menu on a phone, so the button hides there. */
  phoneInMore?: boolean
  /** One button that makes the deal the same way and opens the quote builder on it ("New quote for more work"). */
  quoteLabel?: string
}

/**
 * New deal for an existing customer (POST /api/customers/[id]/add-on-opportunity; works for a customer with no deal yet, e.g. a
 * Jobber import). "Quote a package" is the same deal + the quote builder opened with that package on it (`quoteBuilderHref`);
 * offered only when GET /api/quote-packages lists packages this person may quote (never for a roofing company).
 */
export default function CreateAddOnOpportunityButton({ customerId, customerName = null, inline = false, phoneInMore = false, quoteLabel }: Props) {
  const router = useRouter()
  const [pickPackage, setPickPackage] = useState(false)
  const packages = useQuotePackages()
  const [quotePackage, setQuotePackage] = useState<string | null>(null)
  // A second tap while a deal is being made must not make a second deal (state arrives too late; a ref is set on the tap).
  const inFlight = useRef(false)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Property picker: shown only when the customer has 2+ active properties (lib/properties.ts). With 0 or 1 the flow is
  // the old confirm, and the server takes the address from the customer's latest deal as before.
  const [choices, setChoices] = useState<Property[] | null>(null)
  const [picked, setPicked] = useState<string>('')

  // The tap path arms the guard BEFORE its first await; it is released only when the person still has to decide (property picker,
  // confirm) or the save failed. After a successful save the page navigates away, so it stays armed.
  const start = async (pkg: string | null = null) => {
    if (inFlight.current) return
    inFlight.current = true
    setError(null)
    setQuotePackage(pkg)
    const res = await fetch(`/api/customers/${customerId}/properties`, { cache: 'no-store' }).catch(() => null)
    if (!res || !res.ok) {
      // Never fall back to the plain confirm on a failed read: a customer with several houses would get a deal on the wrong address.
      setError("Couldn't load properties. Try again.")
      inFlight.current = false
      return
    }
    const data = (await res.json().catch(() => ({}))) as { ready?: boolean; properties?: Property[] }
    const active = data.ready && Array.isArray(data.properties) ? data.properties.filter((p) => p.active) : []
    if (active.length >= 2) {
      setPicked('') // 2+ properties: nothing preselected, the person picks the house
      setChoices(active)
      inFlight.current = false
      return
    }
    // A package was just picked: that tap is the confirmation.
    if (pkg) return void (await saveDeal(null, pkg))
    const ok = await confirmDialog({
      title: 'New deal?',
      description: 'This keeps the original completed project separate.',
      confirmLabel: 'Create deal',
    })
    if (ok) await saveDeal(null, null)
    else inFlight.current = false
  }

  /** The property picker's button: its own tap, guarded the same way. */
  const createAddOnOpportunity = async (propertyId: string | null) => {
    if (inFlight.current) return
    inFlight.current = true
    await saveDeal(propertyId, quotePackage)
  }

  /** Called with the guard already armed. */
  const saveDeal = async (propertyId: string | null, pkg: string | null) => {
    let navigated = false
    setCreating(true)
    setError(null)

    try {
      const response = await fetch(`/api/customers/${customerId}/add-on-opportunity`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        ...(propertyId ? { body: JSON.stringify({ propertyId }) } : {}),
      })
      const data = await response.json().catch(() => ({}))

      if (!response.ok) {
        throw new Error(data.error || 'Could not create the deal.')
      }

      if (data.opportunity_id && (pkg || quoteLabel)) {
        navigated = true
        router.push(quoteBuilderHref({ opportunityId: data.opportunity_id, customerName, customerAddress: typeof data.address_text === 'string' ? data.address_text : '', ...(pkg ? { planTemplate: pkg } : {}) }))
        return
      }
      if (data.opportunity_id) {
        navigated = true
        router.push(`/opportunities/${data.opportunity_id}`)
        return
      }

      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the deal.')
    } finally {
      // After a successful save the page normally leaves; if it has not left after a short grace (navigation blocked or failed),
      // release the guard so the person is not stuck with a dead button. A tap inside the grace still cannot make a second deal.
      if (!navigated) inFlight.current = false
      else window.setTimeout(() => { inFlight.current = false }, NAV_GRACE_MS)
      setCreating(false)
    }
  }

  const addOnButton = (
      <button
        type="button"
        onClick={() => void start(null)}
        data-phone-more={phoneInMore ? 'new-deal' : undefined}
        disabled={creating}
        className={quoteLabel ? buttonVariants({ variant: 'secondary', className: 'border-2 border-ink text-base font-semibold' }) : inline
          ? buttonVariants({ variant: 'secondary', className: phoneInMore ? 'min-h-tap max-sm:hidden' : 'min-h-tap' }) // beside a record's address: never a second solid button
          : 'inline-flex min-h-tap items-center gap-2 px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400 disabled:cursor-not-allowed text-sm font-medium'}
      >
        {quoteLabel ? null : (
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
          </svg>
        )}
        {creating ? 'Creating...' : quoteLabel ?? 'New deal'}
      </button>
  )

  return (
    <div className={inline ? 'flex flex-wrap items-center gap-2' : 'flex flex-col items-end gap-2'}>
      {/* The add-on button is always the first child, exactly the old markup, so it never moves when packages finish loading.
          No packages (roofing, or a person who may not quote) = nothing else; otherwise "Quote a package" appears BELOW it. */}
      {addOnButton}
      {packages.length > 0 && !quoteLabel ? (
        <Button type="button" variant="secondary" className="min-h-tap" disabled={creating} onClick={() => setPickPackage(true)}>
          Quote a package
        </Button>
      ) : null}
      {pickPackage ? (
        <Dialog open onOpenChange={(open) => !open && setPickPackage(false)}>
          <DialogContent title="Quote a package" description="Starts a new deal for this customer and opens the quote with the package on it.">
            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2" data-testid="addon-packages">
              {packages.map((p) => (
                <li key={p.id} className="flex flex-col">
                  <PackageTile pkg={p}>
                    <Button
                      type="button"
                      className="min-h-tap flex-1"
                      loading={creating}
                      onClick={() => {
                        setPickPackage(false)
                        void start(p.id)
                      }}
                    >
                      Quote {p.name}
                    </Button>
                  </PackageTile>
                </li>
              ))}
            </ul>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={() => setPickPackage(false)}>
                Cancel
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
      {error && <p className={`max-w-xs text-sm text-danger ${inline ? '' : 'text-right'}`}>{error}</p>}
      {choices ? (
        <Dialog open onOpenChange={(open) => { if (!open && !creating) { setChoices(null); setQuotePackage(null) } }}>
          <DialogContent title="Which property?" description="The new deal uses this property's address. The original project stays separate.">
            <fieldset className="flex flex-col gap-2">
              <legend className="sr-only">Property</legend>
              {choices.map((p) => (
                <label key={p.id} className="flex min-h-tap cursor-pointer items-center gap-3 rounded-ui border border-surface-line px-3 py-2 text-ui-base text-ink has-[:checked]:border-brand-700">
                  <input type="radio" name="addon-property" value={p.id} checked={picked === p.id} onChange={() => setPicked(p.id)} className="h-5 w-5 shrink-0" />
                  <span className="break-words text-ink">{propertyDisplayName(p)}</span>
                </label>
              ))}
            </fieldset>
            {error ? <p role="alert" className="text-ui-base text-danger">{error}</p> : null}
            <DialogFooter>
              <Button type="button" variant="secondary" disabled={creating} onClick={() => { setChoices(null); setQuotePackage(null) }}>
                Cancel
              </Button>
              <Button type="button" loading={creating} disabled={!picked} onClick={() => void createAddOnOpportunity(picked)}>
                {quotePackage ? 'Start the quote' : 'Create deal'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  )
}
