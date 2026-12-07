import { NextResponse } from 'next/server'

import { readCappedBody } from '@/lib/read-capped-body'
import { parseResendEvent, processResendEvent, resendWebhookSecret, verifySvixSignature } from '@/lib/resend-webhook'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

const MAX_BODY = 256 * 1024

/**
 * Resend webhook (public: every request must carry a valid Svix signature for RESEND_WEBHOOK_SECRET; refused while it is unset).
 * ONE endpoint for every company: the company is decided by the From of the email the event is about (lib/resend-webhook.ts),
 * never by the host. Permanent bounces and spam complaints go on that company's opt-out list. 2xx once handled or safely
 * ignored; 500 only when Resend should retry.
 */
export async function POST(request: Request) {
  const secret = resendWebhookSecret()
  if (!secret) return NextResponse.json({ error: 'Email webhook is not set up' }, { status: 503 })
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (declared > MAX_BODY) return NextResponse.json({ error: 'Too large' }, { status: 413 })
  const raw = await readCappedBody(request, MAX_BODY)
  if (raw === null) return NextResponse.json({ error: 'Too large' }, { status: 413 })
  if (!verifySvixSignature(secret, raw, request.headers, Date.now())) return NextResponse.json({ error: 'Bad signature' }, { status: 400 })
  const event = parseResendEvent(raw)
  if (!event) return NextResponse.json({ error: 'Bad body' }, { status: 400 })
  const result = await processResendEvent(createServiceClient(), event)
  return NextResponse.json({ ok: result.status === 200, handled: result.handled }, { status: result.status })
}
