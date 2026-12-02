import { jobHiddenFrom } from '@/lib/category-scope'
import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { requireAuthApi } from '@/lib/auth'
import { resolveOpsAccess } from '@/lib/ops-access'

/** Job board to read, jobs:edit to change; the prices need jobs:financials:view (which honours the money OFF switch). Field roles hold none of these. */
async function scopeAccess(profile: { id: string; role: string; custom_role_id?: string | null }) {
  return resolveOpsAccess(createServiceClient(), profile.id, profile)
}
const FORBIDDEN = () => NextResponse.json({ error: 'Forbidden' }, { status: 403 })

function withoutScopePrices<T extends Record<string, unknown>>(row: T): Omit<T, 'unit_price' | 'line_total'> {
  const { unit_price: _u, line_total: _l, ...rest } = row
  return rest
}

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const { profile } = await requireAuthApi()
    if (await jobHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    const access = await scopeAccess(profile)
    if (!access.canJobBoard || !access.canEditJobs) return FORBIDDEN()
    const jobId = params.id
    
    const body = await request.json()
    const { description, quantity, unit, unit_price } = body

    if (!description?.trim()) {
      return NextResponse.json({ error: 'Description is required' }, { status: 400 })
    }

    const serviceSupabase = createServiceClient()

    // Verify job exists and belongs to user's org
    const { data: job, error: jobError } = await serviceSupabase
      .from('production_jobs')
      .select('id, org_id')
      .eq('id', jobId)
      .eq('org_id', profile.org_id)
      .single()

    if (jobError || !job) {
      return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    }

    const qty = parseFloat(quantity) || 1
    // Someone who cannot see prices cannot set them either (the line is saved unpriced).
    const price = access.canViewJobFinancials ? parseFloat(unit_price) || 0 : 0
    const lineTotal = qty * price

    const { data, error } = await serviceSupabase
      .from('job_additional_scope')
      .insert({
        org_id: profile.org_id,
        job_id: jobId,
        description: description.trim(),
        quantity: qty,
        unit: unit || 'each',
        unit_price: price,
        line_total: lineTotal,
        created_by: profile.id,
      })
      .select()
      .single()

    if (error) {
      console.error('[Additional Scope] Insert error:', error)
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    return NextResponse.json(access.canViewJobFinancials ? data : withoutScopePrices(data))
  } catch (error: any) {
    console.error('[Additional Scope] Error:', error)
    return NextResponse.json({ error: error?.message || 'Failed to add scope item' }, { status: 500 })
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const { profile } = await requireAuthApi()
    if (await jobHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    const access = await scopeAccess(profile)
    if (!access.canJobBoard) return FORBIDDEN()
    const jobId = params.id
    
    const serviceSupabase = createServiceClient()

    const { data, error } = await serviceSupabase
      .from('job_additional_scope')
      .select('*')
      .eq('job_id', jobId)
      .eq('org_id', profile.org_id)
      .order('created_at')

    if (error) {
      console.error('[Additional Scope] Fetch error:', error)
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    return NextResponse.json((data || []).map((r) => (access.canViewJobFinancials ? r : withoutScopePrices(r))))
  } catch (error: any) {
    console.error('[Additional Scope] Error:', error)
    return NextResponse.json({ error: error?.message || 'Failed to fetch scope items' }, { status: 500 })
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const { profile } = await requireAuthApi()
    if (await jobHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    const access = await scopeAccess(profile)
    if (!access.canJobBoard || !access.canEditJobs) return FORBIDDEN()
    const { searchParams } = new URL(request.url)
    const itemId = searchParams.get('itemId')

    if (!itemId) {
      return NextResponse.json({ error: 'Item ID is required' }, { status: 400 })
    }

    const serviceSupabase = createServiceClient()

    const { error } = await serviceSupabase
      .from('job_additional_scope')
      .delete()
      .eq('id', itemId)
      .eq('job_id', params.id)
      .eq('org_id', profile.org_id)

    if (error) {
      console.error('[Additional Scope] Delete error:', error)
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    return NextResponse.json({ success: true })
  } catch (error: any) {
    console.error('[Additional Scope] Error:', error)
    return NextResponse.json({ error: error?.message || 'Failed to delete scope item' }, { status: 500 })
  }
}
