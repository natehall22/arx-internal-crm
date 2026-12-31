/** Team Coaching goals and the commission rate a goal is worked out at, for one person or a whole table. The routes say who may ask. Server only. */
import type { SupabaseClient } from '@supabase/supabase-js'

import type { CoachingGoals } from '@/lib/coaching-goal'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { orgDb } from '@/lib/supabase/org-db'
import { selectIn } from '@/lib/supabase-fetch-all-pages'

export type CoachGoals = { goals: (CoachingGoals & Record<string, unknown>) | null; commissionRate: number | null }
type Plan = { plan_type?: string | null; base_percentage?: number | null; is_active?: boolean | null }

/** A failed goals read throws: never "no goals yet". A failed pay plan read only leaves the rate out. */
export async function loadCoachGoals(admin: SupabaseClient, orgId: string, userIds: readonly string[]): Promise<Map<string, CoachGoals>> {
  const db = orgDb(admin, orgId)
  const today = await orgTodayYmd(admin, orgId)
  const [goals, plans] = await Promise.all([
    selectIn<CoachingGoals & { user_id: string }>(userIds, (part, from, to) => db.from('coaching_goals').select('*').in('user_id', part).order('user_id').range(from, to)),
    selectIn<{ user_id: string; override_percentage: number | null; comp_plans: Plan | Plan[] | null }>(userIds, (part, from, to) =>
      db.from('user_comp_plans').select('user_id, override_percentage, comp_plans(plan_type, base_percentage, flat_amount, is_active)').in('user_id', part)
        .lte('effective_from', today).or(`effective_to.is.null,effective_to.gte.${today}`).order('effective_from', { ascending: false }).order('id').range(from, to)
    ).catch((e) => { console.error('[coaching goals] comp plan', e); return [] }),
  ])
  const goalsOf = new Map(goals.map((g) => [g.user_id, g]))
  return new Map(userIds.map((id) => {
    const mine = plans.find((p) => p.user_id === id) // the newest in effect
    const plan = Array.isArray(mine?.comp_plans) ? mine?.comp_plans[0] : mine?.comp_plans
    const pays = plan?.is_active !== false && (plan?.plan_type === 'percentage' || plan?.base_percentage)
    return [id, { goals: goalsOf.get(id) ?? null, commissionRate: pays ? mine?.override_percentage ?? plan?.base_percentage ?? null : null }]
  }))
}
