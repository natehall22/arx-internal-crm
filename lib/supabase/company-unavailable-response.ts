/**
 * The 503 middleware and requireAuthApi callers give when the company lookup is down (clients keep the session and retry).
 * Route-only: kept apart from lib/supabase/active-session.ts so lib modules loaded by cron / db code never import next/server.
 */
import { NextResponse } from 'next/server'

import { COMPANY_LOOKUP_UNAVAILABLE } from '@/lib/company-host'

export function companyLookupUnavailableResponse(): NextResponse {
  return NextResponse.json({ error: 'Temporarily unavailable', code: COMPANY_LOOKUP_UNAVAILABLE }, { status: 503 })
}
