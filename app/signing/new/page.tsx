export const dynamic = 'force-dynamic'

import { redirect } from 'next/navigation'

import BackLink from '@/components/BackLink'
import Nav from '@/components/Nav'
import SendDocumentFlow from '@/components/signing/SendDocumentFlow'
import { PageHeader } from '@/components/ui/page-header'
import { requireAuth } from '@/lib/auth'
import { formsHelperLine } from '@/lib/signing/forms-copy'
import { loadHasSaleFlow } from '@/lib/signing/sale-flow'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { createServiceClient } from '@/lib/supabase/service'
import { orgDb } from '@/lib/supabase/org-db'

/** Send a form to sign. With a sale-making flow (built-in contracts, quote approval) quotes and contracts are sent from the quote; other companies send their own agreements here. Optional ?customerId=&opportunityId=&jobId=&name=&email= pre-fill the signer and file the signed copy on that customer. */
export default async function NewSignaturePage({ searchParams }: { searchParams: Record<string, string | undefined> }) {
  const { authUser, profile } = await requireAuth({ next: '/signing/new' })
  if (await resolveSalesDocAccessBarred(createServiceClient(), authUser.id, profile)) redirect('/today')
  const clip = (v: string | undefined, n: number) => (v ? v.slice(0, n) : undefined)
  // A development agreement opens here with the builder as the signer (read from the builder's own record, in this company only).
  const development = clip(searchParams.development, 120)
  let name = clip(searchParams.name, 120)
  let email = clip(searchParams.email, 200)
  const customerId = clip(searchParams.customerId, 40)
  if (development && customerId && (!name || !email)) {
    const { data } = await orgDb(createServiceClient(), profile.org_id).from('customers').select('name, email').eq('id', customerId).maybeSingle()
    const c = data as { name?: string | null; email?: string | null } | null
    name = name ?? c?.name?.slice(0, 120) ?? undefined
    email = email ?? c?.email?.slice(0, 200) ?? undefined
  }
  return (
    <>
      <Nav />
      <main className="px-3 py-4">
        <BackLink href="/signing" label="Forms" />
        <PageHeader title={development ? "Send development agreement" : "Send a form to sign"} />
        {!development && <p className="mb-3 text-base text-[#2c2c2a]">{formsHelperLine(await loadHasSaleFlow(createServiceClient(), profile.org_id))}</p>}
        <SendDocumentFlow mode="send" me={{ name: String((profile as { full_name?: string; name?: string }).full_name ?? (profile as { name?: string }).name ?? '').slice(0, 120), email: String((profile as { email?: string }).email ?? '').slice(0, 200) }} prefill={{ templateId: clip(searchParams.template, 40), customerId, opportunityId: clip(searchParams.opportunityId, 40), jobId: clip(searchParams.jobId, 40), name, email, title: clip(searchParams.title, 120), quoteId: clip(searchParams.quoteId, 40), development }} />
      </main>
    </>
  )
}
