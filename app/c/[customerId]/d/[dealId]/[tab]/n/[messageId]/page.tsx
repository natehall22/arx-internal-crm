import FileSinglePage from '@/components/customer-file/FileSinglePage'

export const dynamic = 'force-dynamic'

/** Deep link to one message: the one page renders as usual and the thread (rail / Notes block) scrolls to and flashes it. */
export default function FileTabMessagePage({ params }: { params: { customerId: string; dealId: string; tab: string } }) {
  return <FileSinglePage customerId={params.customerId} dealId={params.dealId} focus={params.tab} />
}
