'use client'

import { useRouter } from 'next/navigation'

import CustomerInvoicesCard from '@/components/billing/CustomerInvoicesCard'

/** The deal file's Billing card: new invoice, statement, terms, and the invoices still to send or collect. */
export default function FileBilling({ customerId }: { customerId: string }) {
  const router = useRouter()
  return <CustomerInvoicesCard customerId={customerId} workOnly onChanged={() => router.refresh()} />
}
