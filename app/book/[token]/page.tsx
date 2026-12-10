import type { Metadata } from 'next'

import CheckupBookingClient from '@/components/checkups/CheckupBookingClient'
import { loadBookingPageState, resolvePublicCheckupBookingLink } from '@/lib/checkup-self-booking'
import { companyForQuote } from '@/lib/quotes/load'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = { title: 'Book your visit', robots: { index: false, follow: false }, referrer: 'no-referrer' }

/**
 * A customer's checkup booking page (no login, no Nav, the company's own brand only). A bad / old / rotated token, a link
 * opened on another company's address, or a company with checkups off all look the same: "not active".
 */
export default async function BookCheckupPage({ params }: { params: { token: string } }) {
  const admin = createServiceClient()
  const link = await resolvePublicCheckupBookingLink(admin, params.token)
  const state = await loadBookingPageState(admin, link)
  if (!link || state.state === 'inactive') return <CheckupBookingClient token={params.token} state={state} company={null} />
  const c = await companyForQuote(admin, link.org_id)
  return <CheckupBookingClient token={params.token} state={state} company={{ name: c.name, phone: c.phone, logoHref: c.logoHref }} />
}
