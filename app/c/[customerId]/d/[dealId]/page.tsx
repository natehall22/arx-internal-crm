import FileSinglePage from '@/components/customer-file/FileSinglePage'

export const dynamic = 'force-dynamic'

/** The whole file on one page; sections open per person (see lib/customer-file/sections.ts). */
export default function DealIndex({ params, searchParams }: { params: { customerId: string; dealId: string }; searchParams: { open?: string | string[]; tab?: string | string[] } }) {
  return <FileSinglePage customerId={params.customerId} dealId={params.dealId} openParam={searchParams.open} tabParam={searchParams.tab} />
}
