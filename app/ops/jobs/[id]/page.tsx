export const dynamic = 'force-dynamic'

import JobView from './JobView'
import { redirectJobToFile } from '@/lib/customer-file/redirects'

export default async function JobDetailPage({ params, searchParams }: { params: { id: string }; searchParams?: Record<string, string | string[] | undefined> }) {
  await redirectJobToFile(params.id, searchParams)
  return <JobView params={params} initialTab={typeof searchParams?.tab === 'string' ? searchParams.tab : null} />
}
