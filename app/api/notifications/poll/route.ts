import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createClient } from '@/lib/supabase/server'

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

  const [unread, prompts, results] = await Promise.all([
    supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('recipient_user_id', profile.id)
      .is('read_at', null),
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

  return NextResponse.json({
    ...(unread.error ? {} : { unread_count: unread.count || 0 }),
    ...(prompts.error ? {} : { prompts: prompts.data || [] }),
    ...(results.error ? {} : { results: results.data || [] }),
  })
}
