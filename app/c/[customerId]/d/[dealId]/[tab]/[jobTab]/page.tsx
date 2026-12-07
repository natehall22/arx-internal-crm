import { notFound } from 'next/navigation'

import FileSinglePage from '@/components/customer-file/FileSinglePage'
import { parseFixTarget } from '@/lib/fix-target'
import { isJobTab } from '@/lib/job-tabs'

export const dynamic = 'force-dynamic'

/** /c/…/job/materials: the one page, with the Job section opened on one of its five parts. */
export default function FileJobTabPage({ params, searchParams }: { params: { customerId: string; dealId: string; tab: string; jobTab: string }; searchParams: { open?: string | string[]; at?: string | string[]; field?: string | string[] } }) {
  if (params.tab !== 'job' || !isJobTab(params.jobTab)) notFound()
  return <FileSinglePage customerId={params.customerId} dealId={params.dealId} focus={params.tab} jobTab={params.jobTab} openParam={searchParams.open} target={parseFixTarget('job', searchParams.at, searchParams.field)} />
}
