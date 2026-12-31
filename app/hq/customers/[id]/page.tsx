import { notFound } from 'next/navigation'

import CustomerView from '@/components/hq/CustomerView'
import { requireHqPage } from '@/lib/hq/access'
import { supportFacts } from '@/lib/hq/facts'
import { hqToday, loadCustomers, loadNotes, loadRequests } from '@/lib/hq/store'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

export default async function HqCustomerPage({ params }: { params: { id: string } }) {
  await requireHqPage()
  const admin = createServiceClient()
  const [{ ready, customers }, { requests }] = await Promise.all([loadCustomers(admin), loadRequests(admin)])
  // The card's own id keeps working after it is tied to a CRM.
  const customer = customers.find((c) => c.key === params.id || c.account?.id === params.id)
  if (!customer) notFound()
  const [notes, support] = await Promise.all([
    customer.account ? loadNotes(admin, customer.account.id) : [],
    customer.facts ? supportFacts(admin, customer.facts.orgId) : null,
  ])
  const crms = customers.flatMap((c) => (c.facts && !c.account ? [{ orgId: c.facts.orgId, name: c.name }] : []))
  return <CustomerView customer={customer} notes={notes} support={support} ready={ready} today={hqToday()} crms={crms} newPeople={requests.length} />
}
