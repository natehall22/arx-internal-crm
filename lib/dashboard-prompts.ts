import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * The person's inspection-outcome prompts that are due (the dashboard's pop-up and "Status Updates Needed"). ONE read for the
 * classic dashboard and the role dashboards. Company-scoped; a failed read is "no prompts" (the dashboard still draws).
 */
export async function loadPendingPrompts(supabase: SupabaseClient, who: { id: string; org_id: string }): Promise<any[]> {
  const { data } = await supabase
    .from('pending_status_prompts')
    .select(`
      *,
      scheduled_appointments(
        *,
        leads(homeowner_name, address_text)
      )
    `)
    .eq('org_id', who.org_id)
    .eq('closer_user_id', who.id)
    .eq('completed', false)
    .lte('prompt_at', new Date().toISOString())
    .order('prompt_at', { ascending: true })
  return (data ?? []) as any[]
}
