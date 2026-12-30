import { NextRequest, NextResponse } from 'next/server'

import { recordTurnedAway } from '@/lib/lead-doors-db'
import { clientIpFromRequest } from '@/lib/public-estimate-rate-limit'
import { REQUEST_PAGE_PATH, cleanFrom, renderRequestPage, type RequestView } from '@/lib/request-page'
import { loadRequestPage, readRequestForm, submitRequest, type RequestPage } from '@/lib/request-page-server'
import { createServiceClient } from '@/lib/supabase/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * https://<company>/request: the company's own request page, public. One plain HTML page with no script, so it works with
 * JavaScript off; the form posts back here. The company is the one this address belongs to, nothing in the page says which.
 */
const HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'private, no-store, max-age=0',
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'self'",
}
const MAX_BYTES = 40_000

const html = (page: RequestPage | null, view: RequestView, status = 200) => new NextResponse(renderRequestPage(page?.company ?? null, view), { status, headers: HEADERS })

async function open(): Promise<RequestPage | null | 'unreadable'> {
  try {
    return await loadRequestPage(createServiceClient())
  } catch (e) {
    console.error('request page: company not readable', e instanceof Error ? e.message : e)
    return 'unreadable'
  }
}
const busy = () => new NextResponse('Temporarily unavailable. Please try again in a minute.', { status: 503, headers: { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '30' } })

export async function GET(request: NextRequest) {
  const page = await open()
  if (page === 'unreadable') return busy()
  if (!page?.source) return html(page, { kind: 'closed' }, 404)
  const q = request.nextUrl.searchParams
  if (q.get('sent') === '1') return html(page, { kind: 'thanks' })
  return html(page, { kind: 'form', values: { from: cleanFrom(q.get('from')) ?? undefined } })
}

export async function POST(request: NextRequest) {
  const page = await open()
  if (page === 'unreadable') return busy()
  if (!page) return html(null, { kind: 'closed' }, 404)
  const problem = (text: string, status: number) => html(page, { kind: 'form', values: {}, problem: { text } }, status)
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BYTES) return problem('That was too long to send. Please shorten your message.', 413)
  let form: ReturnType<typeof readRequestForm>
  try {
    form = readRequestForm(await request.formData())
  } catch {
    return problem('Something went wrong. Please fill in the form again.', 400)
  }
  if (!page.source) {
    // Turned off while someone had the form open: they are told to call, and the owner can still see them.
    if (page.offSource && !form.trap) await recordTurnedAway(createServiceClient(), { orgId: page.orgId, source: page.offSource, reason: 'off', body: form.values, ip: clientIpFromRequest(request) })
    return html(page, { kind: 'closed' }, 404)
  }
  const sent = await submitRequest(createServiceClient(), { ...page, source: page.source }, form, clientIpFromRequest(request))
  // A real page change after sending, so a reload never sends it again.
  if (sent.ok) return new NextResponse(null, { status: 303, headers: { Location: `${REQUEST_PAGE_PATH}?sent=1`, 'Cache-Control': 'no-store' } })
  return html(page, { kind: 'form', values: form.values, problem: sent.problem }, sent.status)
}
