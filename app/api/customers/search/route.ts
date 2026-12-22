import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { canAccessCustomerRecordsFromPermissionNames, isRepLikeCustomerRecordRole } from '@/lib/permissions'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { applyCategoryScope, categoryScopeOf } from '@/lib/category-scope'
import { withoutCustomFields } from '@/lib/custom-fields'
import { closerCustomerIds, ownScopeOfProfile } from '@/lib/closer-scope'
import { chunks } from '@/lib/id-chunks'

export const dynamic = 'force-dynamic'

function normalizePhone(phone: string | null | undefined): string {
  if (!phone) return ''
  return phone.replace(/\D/g, '').slice(-10)
}

// GET - Search customers by name/phone/email
export async function GET(request: Request) {
  try {
    let profile
    try {
      ;({ profile } = await requireAuthApi())
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()

    const customerPermissions = await resolveEffectivePermissionNames(adminClient, profile.id, profile)
    if (!canAccessCustomerRecordsFromPermissionNames(customerPermissions)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    let allowedCustomerIds: string[] | null = null
    if (isRepLikeCustomerRecordRole(profile.role)) {
      // Reps / closers: their own customers only (a deal or job of theirs; lib/closer-scope.ts, the one rule).
      allowedCustomerIds = Array.from((await closerCustomerIds(adminClient, { ...ownScopeOfProfile(profile), scoped: true })) ?? [])
      if (allowedCustomerIds.length === 0) {
        return NextResponse.json({ customers: [] })
      }
    }

    const { searchParams } = new URL(request.url)
    const query = searchParams.get('q')?.trim() || ''

    if (!query || query.length < 2) {
      return NextResponse.json({ customers: [] })
    }

    // One search leg: the query as built, capped at 10; for a rep, read per chunk of their customer ids (lib/id-chunks.ts) and merged.
    const allowed = allowedCustomerIds
    const run = async (build: () => any): Promise<{ data: any[] | null }> => {
      if (!allowed) return build().limit(10)
      const parts = await Promise.all(chunks(allowed).map((part) => build().in('id', part).limit(10)))
      const rows = parts.flatMap((p: { data: any[] | null }) => p.data ?? [])
      rows.sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))
      return { data: rows.slice(0, 10) }
    }

    const normalizedPhone = normalizePhone(query)
    const emailLower = query.toLowerCase()

    // Search by name, phone, or email
    let customers: any[] = []

    // Try exact phone match first (if query looks like a phone)
    if (normalizedPhone.length >= 7) {
      const { data: phoneMatches } = await run(() => {
        const q = adminClient
          .from('customers')
          .select('*')
          .eq('org_id', profile.org_id)
          .ilike('phone', `%${normalizedPhone.slice(-7)}%`)
        return applyCategoryScope(q, categoryScopeOf(profile))
      })

      if (phoneMatches?.length) {
        customers = phoneMatches
      }
    }

    // Try email match
    if (customers.length === 0 && query.includes('@')) {
      const { data: emailMatches } = await run(() => {
        const q = adminClient
          .from('customers')
          .select('*')
          .eq('org_id', profile.org_id)
          .ilike('email', `%${emailLower}%`)
        return applyCategoryScope(q, categoryScopeOf(profile))
      })

      if (emailMatches?.length) {
        customers = emailMatches
      }
    }

    // Fall back to name search
    if (customers.length === 0) {
      const { data: nameMatches } = await run(() => {
        const q = adminClient
          .from('customers')
          .select('*')
          .eq('org_id', profile.org_id)
          .ilike('name', `%${query}%`)
          .order('created_at', { ascending: false })
        return applyCategoryScope(q, categoryScopeOf(profile))
      })

      customers = nameMatches || []
    }

    // Custom field values only travel through the Customer File cards (field-role rule there).
    return NextResponse.json({ customers: (customers ?? []).map((c: Record<string, unknown>) => withoutCustomFields(c)) })

  } catch (error) {
    console.error('Error in GET /api/customers/search:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
