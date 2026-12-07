export const dynamic = 'force-dynamic'

import JobView from './JobView'
import FixTargetArrival from '@/components/FixTargetArrival'
import { redirectJobToFile } from '@/lib/customer-file/redirects'
import { jobTabForTarget, parseFixTarget } from '@/lib/fix-target'

export default async function JobDetailPage({ params, searchParams }: { params: { id: string }; searchParams?: { at?: string | string[]; field?: string | string[] } }) {
  // A fix link (?at=<section>&field=<control>): the redirect to the Customer File carries it; the old page (redirect off) opens that part and arrives there.
  const fix = parseFixTarget('job', searchParams?.at, searchParams?.field)
  await redirectJobToFile(params.id, { fix })
  return (
    <>
      <JobView params={params} initialTab={jobTabForTarget(fix)} />
      {fix ? <FixTargetArrival target={fix} /> : null}
    </>
  )
}
