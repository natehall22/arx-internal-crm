import FileSinglePage from '@/components/customer-file/FileSinglePage'

export const dynamic = 'force-dynamic'

/** An old tab URL (/overview, /sales, /job, /money, /files, /notes): the one page, scrolled to that section. */
export default function FileTabPage({ params, searchParams }: { params: { customerId: string; dealId: string; tab: string }; searchParams: { open?: string | string[]; tab?: string | string[] } }) {
  return <FileSinglePage customerId={params.customerId} dealId={params.dealId} focus={params.tab} openParam={searchParams.open} tabParam={searchParams.tab} />
}
