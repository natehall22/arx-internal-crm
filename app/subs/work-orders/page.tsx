export const dynamic = 'force-dynamic'

import { requireAuth } from '@/lib/auth'
import { redirect } from 'next/navigation'
import SubWorkOrdersClient from './SubWorkOrdersClient'
import { SERVICE_VISIT_TYPE } from '@/lib/service-plans'
import { loadSubForUser, loadSubWorkOrders } from '@/lib/sub-portal'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * The sub's work orders (service-plan visits are worked from the crew's phone link, not here). Reads only through lib/sub-portal.ts:
 * finished ones stay as a record (number, type, status, dates, photo counts) with no address, customer, notes or description.
 */
export default async function SubWorkOrdersPage() {
  const { profile } = await requireAuth()
  const admin = createServiceClient()
  const sub = await loadSubForUser(admin, profile)
  if (!sub) redirect('/dashboard')
  const workOrders = await loadSubWorkOrders(admin, sub, SERVICE_VISIT_TYPE)
  return <SubWorkOrdersClient workOrders={workOrders} companyName={sub.companyName || 'Sub Portal'} />
}
