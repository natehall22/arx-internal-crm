'use client'

import Link from 'next/link'
import { useCallback, useRef } from 'react'

import ContactActions, { type ContactActionsHandle } from '@/components/customer/ContactActions'
import EditCustomerButton, { type EditCustomerHandle } from '@/components/customers/EditCustomerSheet'
import DeleteOpportunityButton, { type DeleteOpportunityHandle } from '@/components/DeleteOpportunityButton'
import { useSendForm } from '@/components/signing/SendFormButton'
import { useQuickAction } from '@/lib/customer-file/quick-events'
import { Button } from '@/components/ui/button'
import { MoreMenu, type MoreMenuItem } from '@/components/ui/more-menu'

/**
 * Call / Text / Email (each its own color, all 44px), in the file header. The log-contact sheet lives here (the quick-action
 * box starts it, see lib/customer-file/quick-events.ts).
 */
export function FileContactButtons({ customer, dealId, surface }: { customer: { phone: string | null; email: string | null }; dealId: string; surface: 'job' | 'overview' }) {
  const contact = useRef<ContactActionsHandle>(null)
  useQuickAction('log_contact', useCallback(() => contact.current?.openLog(), []))
  return <ContactActions ref={contact} dealId={dealId} phone={customer.phone} email={customer.email} surface={surface} showLog={false} numberOnCall />
}

/**
 * The header's More menu with Edit customer. The send-a-form sheet lives here too, not inside the menu, so it keeps its state.
 * The caller passes only what the viewer may do (canEditCustomer, canSendForm): same gates as before.
 */
export default function FileActions({
  customer,
  deal,
  canEditCustomer,
  canSendForm,
  extraItems = [],
  phoneAdds = [],
  deleteDeal = false,
  newQuote = null,
}: {
  customer: { id: string; name: string | null; phone: string | null; email: string | null; address_text: string | null }
  deal: { id: string; address_text: string | null; lead_id: string | null }
  canEditCustomer: boolean
  canSendForm: boolean
  /** More-menu entries a caller adds (a builder's Start quote). */
  extraItems?: MoreMenuItem[]
  /** "+ Add property" / "New deal" listed here on a phone (their buttons are hidden there). */
  phoneAdds?: Array<'add-property' | 'new-deal'>
  deleteDeal?: boolean
  /** Start another quote, beside More (only for people who may quote, and never when the next step already is that). */
  newQuote?: { href: string; label: string } | null
}) {
  const edit = useRef<EditCustomerHandle>(null)
  const remove = useRef<DeleteOpportunityHandle>(null)
  const form = useSendForm({ customerId: customer.id, opportunityId: deal.id, name: customer.name, email: customer.email })

  const startForm = form.start
  useQuickAction('send_form', useCallback(() => { if (canSendForm) void startForm() }, [canSendForm, startForm]))
  const items: MoreMenuItem[] = [...(canEditCustomer ? [{ key: 'edit-customer', label: 'Edit customer', onSelect: () => edit.current?.open() }] : []), ...phoneAdds.map((k) => ({ key: k, label: k === 'add-property' ? 'Add property' : 'New deal', phoneOnly: true, onSelect: () => document.querySelector<HTMLButtonElement>(`[data-phone-more="${k}"]`)?.click() })), ...extraItems, ...(deleteDeal ? [{ key: 'delete-deal', label: 'Delete deal', onSelect: () => remove.current?.open() }] : [])]

  return (
    <div className="flex flex-wrap items-center gap-2">
      {newQuote ? <Button asChild variant="secondary" size="sm"><Link href={newQuote.href}>{newQuote.label}</Link></Button> : null}
      <MoreMenu items={items} />
      {canEditCustomer ? <EditCustomerButton ref={edit} hideTrigger customer={customer} deal={deal} /> : null}
      {canSendForm ? form.dialog : null}
      {deleteDeal ? <DeleteOpportunityButton ref={remove} hideTrigger opportunityId={deal.id} customerName={customer.name ?? undefined} /> : null}
    </div>
  )
}
