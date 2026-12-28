import { insertOpportunityRow } from '@/lib/new-deal'
import { getActiveSessionUser } from '@/lib/supabase/active-session'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { categoryScopeOf, leadInScope, limitCol } from '@/lib/category-scope'
import { leadHiddenFromCloser } from '@/lib/contact-scope'
import { customerIdForLead } from '@/lib/customer-file/ensure-customer'
import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { dealOwnPin, findDealPin, isAnotherHouse } from '@/lib/deal-own-pin'
import { ensureLeadHasMapPinOrThrow } from '@/lib/lead-map-pin'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

function getSessionFromRequest(req: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const projectRef = supabaseUrl.match(/https:\/\/([^.]+)\./)?.[1] || ''
  const cookieName = `sb-${projectRef}-auth-token`

  const singleCookie = req.cookies.get(cookieName)
  if (singleCookie?.value) {
    try {
      const decoded = decodeURIComponent(singleCookie.value)
      return JSON.parse(decoded)
    } catch {
      return null
    }
  }

  const chunks: string[] = []
  let i = 0
  while (true) {
    const chunk = req.cookies.get(`${cookieName}.${i}`)
    if (!chunk?.value) break
    chunks.push(chunk.value)
    i++
  }

  if (chunks.length > 0) {
    try {
      const decoded = decodeURIComponent(chunks.join(''))
      return JSON.parse(decoded)
    } catch {
      return null
    }
  }

  return null
}

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
    const sessionData = getSessionFromRequest(request)

    if (!sessionData?.access_token) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }


    const activeSession = await getActiveSessionUser(sessionData.access_token)
    if (activeSession.unavailable) return companyLookupUnavailableResponse()
    const {
      data: { user },
      error: userError,
    } = activeSession
    if (userError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()

    const { data: profile, error: profileError } = await adminClient
      .from('users')
      .select(`id, org_id, role, is_super_admin${await limitCol()}` as '*')
      .eq('id', user.id)
      .single()

    if (profileError || !profile?.org_id) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 })
    }

    const leadId = params.id
    // Four independent reads, asked together; the answers are checked in the same order as before.
    const [inScope, hidden, { data: lead, error: leadError }, { data: existingOpp }] = await Promise.all([
      leadInScope(adminClient, profile.org_id, categoryScopeOf(profile), leadId),
      leadHiddenFromCloser(adminClient, profile, leadId),
      adminClient.from('leads').select('*').eq('id', leadId).eq('org_id', profile.org_id).maybeSingle(),
      adminClient
        .from('opportunities')
        .select('id, address_text, lat, lng')
        .eq('org_id', profile.org_id)
        .eq('lead_id', leadId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ])
    if (!inScope || hidden) return NextResponse.json({ error: 'Lead not found' }, { status: 404 })

    if (leadError) {
      console.error('Create opportunity from lead — lead query error:', leadError)
      return NextResponse.json(
        { error: 'Could not load lead', details: leadError.message },
        { status: 500 }
      )
    }

    if (!lead) {
      return NextResponse.json({ error: 'Lead not found' }, { status: 404 })
    }

    if (existingOpp?.id && isAnotherHouse(existingOpp, lead)) {
      // The deal is at its own address: it keeps its own pin. One that has none, or holds the lead's, gets its address looked up.
      if (!dealOwnPin(existingOpp, lead)) {
        const pin = await findDealPin(existingOpp.address_text, lead)
        const { error: pinError } = await adminClient.from('opportunities').update({ lat: pin?.lat ?? null, lng: pin?.lng ?? null }).eq('id', existingOpp.id).eq('org_id', profile.org_id)
        if (pinError) console.error('Could not set the deal\'s own map pin:', pinError.message)
      }
      return NextResponse.json({ opportunity_id: existingOpp.id, already_exists: true }, { status: 200 })
    }

    if (existingOpp?.id) {
      try {
        const mapPin = await ensureLeadHasMapPinOrThrow(adminClient, {
          id: lead.id,
          org_id: profile.org_id,
          address_text: lead.address_text,
          lat: lead.lat,
          lng: lead.lng,
        })
        await adminClient
          .from('opportunities')
          .update({ lat: mapPin.lat, lng: mapPin.lng })
          .eq('id', existingOpp.id)
          .eq('org_id', profile.org_id)
      } catch (error) {
        console.error('Could not refresh existing opportunity map pin:', error)
      }

      return NextResponse.json(
        { opportunity_id: existingOpp.id, already_exists: true },
        { status: 200 }
      )
    }

    const ownerUserId = lead.closer_user_id || profile.id
    const setterUserId = lead.owner_user_id || null
    const mapPin = await ensureLeadHasMapPinOrThrow(adminClient, {
      id: lead.id,
      org_id: profile.org_id,
      address_text: lead.address_text,
      lat: lead.lat,
      lng: lead.lng,
    })

    // Omit `source` — some DBs have no `source` on opportunities (see canvass/lead insert).
    const { data: created, error: insertError } = await insertOpportunityRow(adminClient, profile.org_id, {
        org_id: profile.org_id,
        lead_id: leadId,
        customer_id: await customerIdForLead(adminClient, profile.org_id, lead as never),
        owner_user_id: ownerUserId,
        setter_user_id: setterUserId,
        status: 'open',
        address_text: lead.address_text || null,
        lat: mapPin.lat,
        lng: mapPin.lng,
        notes: lead.notes || null,
      }, 'id')

    if (insertError || !created?.id) {
      console.error('Create opportunity from lead failed:', insertError)
      return NextResponse.json(
        { error: insertError?.message || 'Failed to create opportunity' },
        { status: 500 }
      )
    }

    await Promise.all([
      adminClient
        .from('scheduled_appointments')
        .update({ opportunity_id: created.id })
        .eq('org_id', profile.org_id)
        .eq('lead_id', leadId)
        .is('opportunity_id', null),
      adminClient.from('activities').insert({
        org_id: profile.org_id,
        lead_id: leadId,
        opportunity_id: created.id,
        user_id: profile.id,
        type: 'status_change',
        body: 'Opportunity created manually from lead',
      }),
    ])

    revalidatePath(`/leads/${leadId}`)
    revalidatePath('/opportunities')

    return NextResponse.json({ opportunity_id: created.id, already_exists: false })
  } catch (e) {
    console.error('POST /api/leads/[id]/opportunity', e)
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Internal server error' },
      { status: 500 }
    )
  }
}
