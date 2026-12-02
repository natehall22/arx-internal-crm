'use client'

import { useRef } from 'react'

import ContactActions, { type ContactActionsHandle } from '@/components/customer/ContactActions'
import EditCustomerButton, { type EditCustomerHandle } from '@/components/customers/EditCustomerSheet'
import RemindButton from '@/components/reminders/RemindButton'
import { useSendForm } from '@/components/signing/SendFormButton'
import { MoreMenu, type MoreMenuItem } from '@/components/ui/more-menu'

/**
 * The Customer File's action row: Call / Text / Email / Remind (each its own color, all 44px) and ONE More menu holding the
 * rest (Log contact, Edit customer, Send a form). The sheets those items open live out here, not inside the menu, so they keep
 * their state when it closes. The caller passes only what the viewer may do (canEditCustomer, canSendForm): same gates as before.
 */
export default function FileActions({
  customer,
  deal,
  jobId,
  surface,
  canEditCustomer,
  canSendForm,
}: {
  customer: { id: string; name: string | null; phone: string | null; email: string | null; address_text: string | null }
  deal: { id: string; address_text: string | null; lead_id: string | null }
  jobId: string | null
  surface: 'job' | 'overview'
  canEditCustomer: boolean
  canSendForm: boolean
}) {
  const contact = useRef<ContactActionsHandle>(null)
  const edit = useRef<EditCustomerHandle>(null)
  const form = useSendForm({ customerId: customer.id, opportunityId: deal.id, name: customer.name, email: customer.email })

  const items: MoreMenuItem[] = [
    { key: 'log-contact', label: 'Log contact', onSelect: () => contact.current?.openLog() },
    ...(canEditCustomer ? [{ key: 'edit-customer', label: 'Edit customer', onSelect: () => edit.current?.open() }] : []),
    ...(canSendForm ? [{ key: 'send-form', label: form.busy ? 'Opening…' : 'Send a form', disabled: form.busy, onSelect: () => void form.start() }] : []),
  ]

  return (
    <div className="flex flex-wrap items-center gap-2">
      <ContactActions ref={contact} dealId={deal.id} phone={customer.phone} email={customer.email} surface={surface} showLog={false} />
      <RemindButton target={jobId ? { jobId, customerId: customer.id } : { customerId: customer.id }} />
      <MoreMenu items={items} />
      {canEditCustomer ? <EditCustomerButton ref={edit} hideTrigger customer={customer} deal={deal} /> : null}
      {canSendForm ? form.dialog : null}
    </div>
  )
}
