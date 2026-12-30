import { NextResponse, type NextRequest } from 'next/server'

import type { FindCompanyProblem } from '@/app/login/FindCompanyForm'
import {
  LAST_COMPANY_COOKIE,
  classifyHost,
  companyAppUrl,
  lookupCompanyBySubdomain,
  lookupSubdomainAlias,
  requestHost,
  subdomainFromTyped,
} from '@/lib/company-host'
import { clientIpFromRequest, consumePublicEstimateRateLimit } from '@/lib/public-estimate-rate-limit'
import { safeNextPath } from '@/lib/safe-next-path'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

/** `to` is our own path or an address built by companyAppUrl, never the request's host or anything typed. */
const go = (to: string) => new NextResponse(null, { status: 303, headers: { location: to, 'cache-control': 'no-store' } })

export function GET() {
  return go('/login')
}

/**
 * "Your company's address" on the bare product address's sign-in page → that company's own sign-in page. It says no more
 * than opening the address itself would: found (a renamed company's old name too), not found, or try again.
 */
export async function POST(req: NextRequest) {
  if (classifyHost(requestHost(req)).kind !== 'apex') {
    return NextResponse.json({ error: 'Not found' }, { status: 404, headers: { 'cache-control': 'no-store' } })
  }

  const form = await req.formData().catch(() => null)
  const field = form?.get('address')
  const typed = typeof field === 'string' ? field.trim() : ''
  const next = safeNextPath(form?.get('next'), '')

  const back = (problem: FindCompanyProblem) => {
    const query = new URLSearchParams({ problem })
    if (typed) query.set('address', typed.slice(0, 200))
    if (next) query.set('next', next)
    return go(`/login?${query}`)
  }

  if (!typed) return back('blank')
  const limit = consumePublicEstimateRateLimit({ key: `find-company:${clientIpFromRequest(req)}`, limit: 30, windowMs: 10 * 60_000 })
  if (!limit.ok) return back('slow')

  let subdomain = subdomainFromTyped(typed)
  if (!subdomain) return back('unknown')
  const company = await lookupCompanyBySubdomain(subdomain)
  if (company.status === 'error') return back('unavailable')
  if (company.status === 'not_found') {
    const alias = await lookupSubdomainAlias(subdomain)
    if (alias.status === 'error') return back('unavailable')
    if (alias.status === 'not_found') return back('unknown')
    subdomain = alias.subdomain
  }

  const address = companyAppUrl(subdomain)
  if (!address) return back('unknown')
  const res = go(`${address}/login${next ? `?next=${encodeURIComponent(next)}` : ''}`)
  // Fills the box in next time. This host only (never the companies' addresses), and only the sign-in page is sent it.
  res.cookies.set(LAST_COMPANY_COOKIE, subdomain, {
    path: '/login',
    httpOnly: true,
    secure: req.url.startsWith('https'),
    sameSite: 'lax',
    maxAge: 180 * 24 * 60 * 60,
  })
  return res
}
