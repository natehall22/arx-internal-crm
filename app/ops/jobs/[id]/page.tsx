export const dynamic = 'force-dynamic'

import JobView from './JobView'
import { redirectJobToFile } from '@/lib/customer-file/redirects'

export default async function JobDetailPage({ params, searchParams }: { params: { id: string }; searchParams?: { fix?: string } }) {
  await redirectJobToFile(params.id, searchParams?.fix)
  return <JobView params={params} />
}
