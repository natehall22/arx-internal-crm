import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

/**
 * GET /api/crew/day-sw — public: the crew day service worker's kill switch (public/crew-sw.js, lib/service-worker-scope.ts).
 * `CREW_SW_OFF=1` in the environment → `{ off: true }`: phones unregister the crew worker and delete its saved pages. Nothing else.
 */
export async function GET() {
  return NextResponse.json({ off: process.env.CREW_SW_OFF === '1' }, { headers: { 'Cache-Control': 'no-store, private' } })
}
