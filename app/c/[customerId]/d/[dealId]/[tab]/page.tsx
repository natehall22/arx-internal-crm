import FileSinglePage from '@/components/customer-file/FileSinglePage'
import { fixKindForSection, parseFixTarget } from '@/lib/fix-target'

export const dynamic = 'force-dynamic'

type Search = { open?: string | string[]; at?: string | string[]; field?: string | string[] }

/** An old tab URL (/overview, /sales, /job, /money, /files, /notes): the one page, scrolled to that section. `?at=` (a fix link) scrolls to a block inside it. */
export default function FileTabPage({ params, searchParams }: { params: { customerId: string; dealId: string; tab: string }; searchParams: Search }) {
  const kind = fixKindForSection(params.tab)
  const target = kind ? parseFixTarget(kind, searchParams.at, searchParams.field) : null
  return <FileSinglePage customerId={params.customerId} dealId={params.dealId} focus={params.tab} openParam={searchParams.open} target={target} />
}
