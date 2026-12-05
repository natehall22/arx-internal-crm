import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { cleanRepSignatureInput, loadRepSignature, saveRepSignature } from '@/lib/rep-signature'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** GET — the signed-in person's own adopted signature (lib/rep-signature.ts), for the agreement's step 3. */
export async function GET() {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const view = await loadRepSignature(createServiceClient(), profile)
  return NextResponse.json(view, { headers: { 'cache-control': 'no-store' } })
}

/** PUT { name, title, method, image? } — save YOUR OWN signature. There is no user id input: nobody saves one for someone else. */
export async function PUT(request: Request) {
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  let profile, support
  try {
    ;({ profile, support } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  // A signature is the person's own act: support (acting as them) never adopts one, and nothing is uploaded first.
  if (support) return NextResponse.json({ error: 'Support cannot save a signature for someone' }, { status: 403 })
  const input = cleanRepSignatureInput(await request.json().catch(() => null))
  if ('error' in input) return NextResponse.json({ error: input.error }, { status: 400 })
  const saved = await saveRepSignature(createServiceClient(), { id: profile.id, org_id: profile.org_id }, input)
  if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: 500 })
  return NextResponse.json({ ok: true })
}
