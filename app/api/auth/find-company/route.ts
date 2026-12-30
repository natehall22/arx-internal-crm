import { NextResponse, type NextRequest } from 'next/server'

import type { FindCompanyProblem } from '@/app/login/FindCompanyForm'
import {
  LAST_COMPANY_COOKIE,
  classifyHost,
  companyAppUrl,
  lookupCompanyBySubdomain,
  lookupSubdomainAlias,
  requestHost,
  subdomainsFromTyped,
} from '@/lib/company-host'
import { clientIpFromRequest, consumePublicEstimateRateLimit, returnPublicEstimateRateLimit } from '@/lib/public-estimate-rate-limit'
import { safeNextPath } from '@/lib/safe-next-path'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

/** `to` is our own path or an address built by companyAppUrl, never the request's host or anything typed. */
const go = (to: string) => new NextResponse(null, { status: 303, headers: { location: to, 'cache-control': 'no-store' } })

/** A web name → the company's current one (a renamed company's old name too). */
async function currentName(name: string): Promise<{ status: 'found'; name: string } | { status: 'not_found' | 'error' }> {
  const company = await lookupCompanyBySubdomain(name)
  if (company.status !== 'not_found') return company.status === 'found' ? { status: 'found', name } : { status: 'error' }
  const alias = await lookupSubdomainAlias(name)
  return alias.status === 'moved' ? { status: 'found', name: alias.subdomain } : { status: alias.status }
}

export function GET() {
  return go('/login')
}

/**
 * "Your company's web address" on the bare product address's sign-in page → that company's own sign-in page. It says no more
 * than opening the address itself would: found (a renamed company's old name too), not found, or try again.
 */
export async function POST(req: NextRequest) {
  if (classifyHost(requestHost(req)).kind !== 'apex') {
    return NextResponse.json({ error: 'Not found' }, { status: 404, headers: { 'cache-control': 'no-store' } })
  }
  // Only our own page may send this form (a browser says where it came from; an old one says nothing).
  const site = req.headers.get('sec-fetch-site')?.trim().toLowerCase()
  if (site === 'cross-site' || site === 'same-site') {
    return NextResponse.json({ error: 'Cross-site request refused' }, { status: 403, headers: { 'cache-control': 'no-store' } })
  }

  const form = await req.formData().catch(() => null)
  const field = form?.get('company')
  const typed = typeof field === 'string' ? field.trim() : ''
  const next = safeNextPath(form?.get('next'), '')

  const back = (problem: FindCompanyProblem) => {
    const query = new URLSearchParams({ problem })
    if (typed) query.set('company', typed.slice(0, 200))
    if (next) query.set('next', next)
    return go(`/login?${query}`)
  }

  if (!typed) return back('blank')
  // Only names that are not found use up tries, so an office signing in from one connection is never held up.
  const key = `find-company:${clientIpFromRequest(req)}`
  if (!consumePublicEstimateRateLimit({ key, limit: 30, windowMs: 10 * 60_000 }).ok) return back('slow')

  const answers = await Promise.all(subdomainsFromTyped(typed).map(currentName))
  if (answers.some((a) => a.status === 'error')) {
    returnPublicEstimateRateLimit(key)
    return back('unavailable')
  }
  // Two different companies ("Acme Lawn": acmelawn and acme-lawn): never pick, and say no more than "not found".
  const found = Array.from(new Set(answers.flatMap((a) => (a.status === 'found' ? [a.name] : []))))
  const address = found.length === 1 ? companyAppUrl(found[0]) : null
  if (!address) return back('unknown')
  returnPublicEstimateRateLimit(key)
  const res = go(`${address}/login${next ? `?next=${encodeURIComponent(next)}` : ''}`)
  // Fills the box in next time. This host only (never the companies' addresses), and only the sign-in page is sent it.
  res.cookies.set(LAST_COMPANY_COOKIE, found[0], {
    path: '/login',
    httpOnly: true,
    secure: req.url.startsWith('https'),
    sameSite: 'lax',
    maxAge: 180 * 24 * 60 * 60,
  })
  return res
}
