import HomeView from '@/components/hq/HomeView'
import { requireHqPage } from '@/lib/hq/access'
import { hqToday, loadCustomers, loadRequests } from '@/lib/hq/store'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

export default async function HqHome() {
  await requireHqPage()
  const admin = createServiceClient()
  const [{ ready, customers }, { requests }] = await Promise.all([loadCustomers(admin), loadRequests(admin)])
  return <HomeView customers={customers} ready={ready} newPeople={requests.length} day={hqToday()} />
}
