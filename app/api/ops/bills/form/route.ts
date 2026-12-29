import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { loadEntryForm, searchBillJobs } from '@/lib/bill-entry-db'
import { createServiceClient } from '@/lib/supabase/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** GET: what the bill form needs (suppliers with their terms, where bills go; ?job= the job it starts with). GET ?q=: jobs to pick from. */
export async function GET(request: Request) {
  const profile = await requireAuthApi().then((s) => s.profile, () => null)
  if (!profile) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const p = new URL(request.url).searchParams
  try {
    const r = p.has('q') ? await searchBillJobs(createServiceClient(), profile, p.get('q')) : await loadEntryForm(createServiceClient(), profile, p.get('job'))
    return r.ok ? NextResponse.json('jobs' in r ? { jobs: r.jobs } : r.form) : NextResponse.json({ error: r.error }, { status: r.status })
  } catch (e) {
    console.error('[supplier bills form]', e)
    return NextResponse.json({ error: 'Could not load this. Try again.' }, { status: 500 })
  }
}
