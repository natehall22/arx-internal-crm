import { NextResponse } from 'next/server'

import { activeCrewDay } from '@/lib/service-plans-access'
import { MY_DAY_TOKEN_PREFIX } from '@/lib/service-plans'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * GET — is this crew phone link still good? The open page asks on focus, on return and every few minutes, and wipes
 * what it shows (addresses, gate codes) the moment the answer is no — a replaced or expired link must not keep showing
 * them on a phone that still has the page open.
 */
export async function GET(_request: Request, { params }: { params: { token: string } }) {
  const crew = await activeCrewDay(createServiceClient(), params.token)
  // A signed-in lead's My day (`me.<crew>`): say when the reason is "nobody signed in", so the page sends them to sign in
  // instead of calling a session a dead link.
  const signedOut = !crew && params.token.startsWith(MY_DAY_TOKEN_PREFIX) ? !(await import('@/lib/auth').then((a) => a.getAuthContext()).catch(() => null)) : false
  return NextResponse.json({ active: !!crew, ...(signedOut ? { signedOut: true } : {}) }, { headers: { 'Cache-Control': 'no-store, private' } })
}
