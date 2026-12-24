import LeadView from './LeadView'
import { redirectLeadToFile } from '@/lib/customer-file/redirects'

export default async function LeadDetailPage({ params, searchParams }: { params: { id: string }; searchParams?: Record<string, string | string[] | undefined> }) {
  await redirectLeadToFile(params.id, searchParams)
  return <LeadView params={params} />
}
