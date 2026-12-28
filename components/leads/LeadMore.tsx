'use client'

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'

import { confirmDialog } from '@/components/ui/confirm-dialog'
import { MoreMenu } from '@/components/ui/more-menu'
import { toast } from '@/components/ui/toast'
import { Button } from '@/components/ui/button'
import { quoteBuilderHref } from '@/lib/quotes/package-quote'

/** The ONE call this page makes to start a lead's deal (the route returns the existing one if there is one). */
async function postDeal(leadId: string): Promise<{ id: string } | { error: string | null }> {
  try {
    const res = await fetch(`/api/leads/${leadId}/opportunity`, { method: 'POST', credentials: 'same-origin' })
    const data = await res.json().catch(() => ({}))
    if (res.ok && typeof data.opportunity_id === 'string') return { id: data.opportunity_id }
    return { error: typeof data.error === 'string' ? data.error : null }
  } catch {
    return { error: null }
  }
}

/** Quote a lead that has no deal yet: makes the deal, then opens the quote builder on it. */
export function NewQuoteButton({ leadId, word, customerName, customerAddress, hasPlace }: { leadId: string; word: string; customerName: string | null; customerAddress: string | null; /** A deal needs an address (or a pin) to stand on. */ hasPlace: boolean }) {
  const router = useRouter()
  const tapped = useRef(false)
  const [busy, setBusy] = useState(false)

  async function start() {
    if (tapped.current) return
    if (!hasPlace) {
      toast.error(`Add the address first, then start the ${word.toLowerCase()}.`)
      window.location.hash = 'edit-contact'
      return
    }
    tapped.current = true
    setBusy(true)
    const deal = await postDeal(leadId)
    // Stays busy on the way to the builder, so a second tap does nothing.
    if ('id' in deal) return router.push(quoteBuilderHref({ opportunityId: deal.id, customerName, customerAddress }))
    // The route's map-pin refusals speak of an inspection; nobody here asked for one.
    const why = /mappable address|place a house pin/i.test(deal.error ?? '') ? 'the address could not be found on the map. Check it, then try again.' : deal.error ?? 'please try again.'
    toast.error(`Could not start the ${word.toLowerCase()}: ${why}`)
    tapped.current = false
    setBusy(false)
  }

  return (
    <Button type="button" variant="secondary" className="min-h-tap w-full sm:w-auto" loading={busy} disabled={busy} onClick={() => void start()}>
      New {word.toLowerCase()}
    </Button>
  )
}

/**
 * The lead page's More menu: the two rare actions. "Create opportunity" is only for a lead whose deal was not made automatically (it
 * stays off when one is linked). "Delete lead" shows only to someone who may delete it; the server decides again.
 */
export default function LeadMore({ leadId, hasOpportunity, canDelete }: { leadId: string; hasOpportunity: boolean; canDelete: boolean }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)

  async function createDeal() {
    if (hasOpportunity || busy) return
    setBusy(true)
    const deal = await postDeal(leadId)
    if ('id' in deal) router.refresh()
    else toast.error(deal.error ?? 'Could not create opportunity')
    setBusy(false)
  }

  async function remove() {
    if (!(await confirmDialog({ title: 'Are you sure you want to delete this lead? This action cannot be undone.', destructive: true }))) return
    setBusy(true)
    try {
      const res = await fetch(`/api/leads/${leadId}`, { method: 'DELETE' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return void toast.error(data.error || 'Failed to delete lead')
      router.push('/leads')
      router.refresh()
    } catch {
      toast.error('Failed to delete lead')
    } finally {
      setBusy(false)
    }
  }

  return (
    <MoreMenu
      items={[
        { key: 'create-deal', label: hasOpportunity ? 'Deal already linked' : 'Create opportunity from lead', disabled: hasOpportunity || busy, onSelect: () => void createDeal() },
        ...(canDelete ? [{ key: 'delete', label: 'Delete Lead', disabled: busy, onSelect: () => void remove() }] : []),
      ]}
    />
  )
}
