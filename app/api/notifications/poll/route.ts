import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { GOPHER_PREFIX, unreadWithSuggestions, withVisibleSuggestions } from '@/lib/gopher/suggestions'
import { isOwnerProfile } from '@/lib/super-admin'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * The one background request of an open tab (lib/notification-poller.ts): the unread badge count, a closer's due feedback prompts
 * and a setter's unread inspection results. The role comes from the profile the auth check just read, so a role change lands on
 * the next poll. A read that fails is left out of the answer so the screen keeps what it had. The list itself is GET /api/notifications.
 */
export async function GET() {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // RLS-bound client: these reads rely on the org policies on the tables below.
  const supabase = createClient()
  const role: string = profile.role || ''
  const isCloser = ['closer', 'rep', 'sales_rep', 'admin', 'manager'].includes(role)
  const isSetter = ['setter', 'canvasser'].includes(role)
  const nothing = { data: [], error: null }
  // Suggestions are only ever written for owners and sales managers, and count only while the person may still see them.
  const mayHaveSuggestions = isOwnerProfile(profile) || role === 'sales_manager'

  const [unread, suggestions, prompts, results] = await Promise.all([
    supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('recipient_user_id', profile.id)
      .is('read_at', null)
      .not('type', 'like', `${GOPHER_PREFIX}%`),
    mayHaveSuggestions
      ? supabase
          .from('notifications')
          .select('type, data, org_id, read_at')
          .eq('recipient_user_id', profile.id)
          .is('read_at', null)
          .like('type', `${GOPHER_PREFIX}%`)
          .limit(10)
      : nothing,
    isCloser
      ? supabase
          .from('pending_status_prompts')
          .select(`
            id,
            appointment_id,
            prompt_at,
            dismissed,
            snooze_count,
            scheduled_appointments!inner (
              id,
              scheduled_for,
              address_text,
              lead_id,
              opportunity_id,
              appointment_type,
              leads (
                id,
                homeowner_name,
                address_text
              ),
              setter:users!scheduled_appointments_canvasser_user_id_fkey (
                full_name
              )
            )
          `)
          .eq('closer_user_id', profile.id)
          .eq('completed', false)
          .lte('prompt_at', new Date().toISOString())
          .order('prompt_at', { ascending: true })
      : nothing,
    isSetter
      ? supabase
          .from('notifications')
          .select('*')
          .eq('recipient_user_id', profile.id)
          .eq('type', 'inspection_outcome')
          .is('read_at', null)
          .order('created_at', { ascending: false })
      : nothing,
  ])

  let unreadCount: number | null = null
  if (!unread.error && !suggestions.error) {
    try {
      const visible = await withVisibleSuggestions(createServiceClient(), profile, suggestions.data || [])
      unreadCount = unreadWithSuggestions(unread.count || 0, visible)
    } catch (e) {
      console.error('notification poll: suggestions not checked', e)
    }
  }

  return NextResponse.json({
    ...(unreadCount === null ? {} : { unread_count: unreadCount }),
    ...(prompts.error ? {} : { prompts: prompts.data || [] }),
    ...(results.error ? {} : { results: results.data || [] }),
  })
}
