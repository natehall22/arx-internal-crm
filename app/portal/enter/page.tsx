import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { CUSTOMER_PRIMARY } from '@/components/customer/ui'
import PortalShell, { Panel } from '@/components/portal/PortalShell'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { loadPortalCompany } from '@/lib/portal/brand'
import { portalOrgForRequest } from '@/lib/portal/server'
import { isWellFormedPortalToken } from '@/lib/portal/tokens'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Open your account', robots: { index: false, follow: false }, referrer: 'no-referrer' }

/**
 * The emailed link lands here. Opening this page does NOT use the link (a mail scanner or a link preview would burn it):
 * only the one tap on "Open my account" does (POST /api/portal/enter).
 */
export default async function PortalEnterPage({ searchParams }: { searchParams: { t?: string } }) {
  const orgId = await portalOrgForRequest()
  if (!orgId || !(await isOrgFeatureOn(orgId, 'customerPortal'))) notFound()
  const company = await loadPortalCompany(createServiceClient(), orgId)
  const t = searchParams.t
  return (
    <PortalShell company={company}>
      <Panel>
        {isWellFormedPortalToken(t) ? (
          <form method="post" action="/api/portal/enter">
            <input type="hidden" name="t" value={t} />
            <h1 className="text-2xl font-semibold">Open your account</h1>
            <p className="mt-2 text-lg">Tap the button to sign in.</p>
            <button type="submit" className={`${CUSTOMER_PRIMARY} mt-4 w-full`}>Open my account</button>
          </form>
        ) : (
          <>
            <h1 className="text-2xl font-semibold">This link is not complete</h1>
            <a href="/portal" className="mt-3 inline-flex min-h-[48px] items-center text-lg font-semibold underline underline-offset-4">Get a new sign-in link</a>
          </>
        )}
      </Panel>
    </PortalShell>
  )
}
