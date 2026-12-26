'use client'

import { useCallback, useRef } from 'react'

import ContactActions, { type ContactActionsHandle } from '@/components/customer/ContactActions'
import EditCustomerButton, { type EditCustomerHandle } from '@/components/customers/EditCustomerSheet'
import DeleteOpportunityButton, { type DeleteOpportunityHandle } from '@/components/DeleteOpportunityButton'
import { useSendForm } from '@/components/signing/SendFormButton'
import { useQuickAction } from '@/lib/customer-file/quick-events'
import { MoreMenu, type MoreMenuItem } from '@/components/ui/more-menu'

/**
 * The Customer File's action row: Call / Text / Email (each its own color, all 44px) and a More menu with Edit customer. The log-contact
 * and send-a-form sheets live here too (the quick-action box starts them, see lib/customer-file/quick-events.ts), not inside a menu,
 * so they keep their state. The caller passes only what the viewer may do (canEditCustomer, canSendForm): same gates as before.
 */
export default function FileActions({
  customer,
  deal,
  surface,
  canEditCustomer,
  canSendForm,
  extraItems = [],
  phoneAdds = [],
  deleteDeal = false,
}: {
  customer: { id: string; name: string | null; phone: string | null; email: string | null; address_text: string | null }
  deal: { id: string; address_text: string | null; lead_id: string | null }
  surface: 'job' | 'overview'
  canEditCustomer: boolean
  canSendForm: boolean
  /** More-menu entries a caller adds (a builder's Start quote). */
  extraItems?: MoreMenuItem[]
  /** "+ Add property" / "New deal" listed here on a phone (their buttons are hidden there). */
  phoneAdds?: Array<'add-property' | 'new-deal'>
  deleteDeal?: boolean
}) {
  const contact = useRef<ContactActionsHandle>(null)
  const edit = useRef<EditCustomerHandle>(null)
  const remove = useRef<DeleteOpportunityHandle>(null)
  const form = useSendForm({ customerId: customer.id, opportunityId: deal.id, name: customer.name, email: customer.email })

  useQuickAction('log_contact', useCallback(() => contact.current?.openLog(), []))
  const startForm = form.start
  useQuickAction('send_form', useCallback(() => { if (canSendForm) void startForm() }, [canSendForm, startForm]))

  const items: MoreMenuItem[] = [...(canEditCustomer ? [{ key: 'edit-customer', label: 'Edit customer', onSelect: () => edit.current?.open() }] : []), ...phoneAdds.map((k) => ({ key: k, label: k === 'add-property' ? 'Add property' : 'New deal', phoneOnly: true, onSelect: () => document.querySelector<HTMLButtonElement>(`[data-phone-more="${k}"]`)?.click() })), ...extraItems, ...(deleteDeal ? [{ key: 'delete-deal', label: 'Delete deal', onSelect: () => remove.current?.open() }] : [])]

  return (
    <div className="flex flex-wrap items-center gap-2">
      <ContactActions ref={contact} dealId={deal.id} phone={customer.phone} email={customer.email} surface={surface} showLog={false} />
      <MoreMenu items={items} />
      {canEditCustomer ? <EditCustomerButton ref={edit} hideTrigger customer={customer} deal={deal} /> : null}
      {canSendForm ? form.dialog : null}
      {deleteDeal ? <DeleteOpportunityButton ref={remove} hideTrigger opportunityId={deal.id} customerName={customer.name ?? undefined} /> : null}
    </div>
  )
}
