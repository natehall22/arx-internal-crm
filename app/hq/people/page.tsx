import HqShell, { NotSetUp } from '@/components/hq/HqShell'
import PeopleView from '@/components/hq/PeopleView'
import { PageHeader } from '@/components/ui/page-header'
import { requireHqPage } from '@/lib/hq/access'
import { loadRequests } from '@/lib/hq/store'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

export default async function HqPeoplePage() {
  await requireHqPage()
  const { ready, requests } = await loadRequests(createServiceClient())
  return (
    <HqShell at="people" newPeople={requests.length}>
      <PageHeader title="New people" className="pb-0" />
      {ready ? null : <NotSetUp />}
      <PeopleView requests={requests} ready={ready} />
    </HqShell>
  )
}
