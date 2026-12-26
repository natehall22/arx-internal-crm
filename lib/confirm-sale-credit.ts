/**
 * THE confirm step for sale credit before a sale is sent or recorded (quote link, agreement, uploaded contract). Anyone who may sell
 * confirms what the deal already says; only owners / admins / operations may change it, or a rep could credit themselves. Saved
 * through the one writer (lib/deal-sale-credit.ts).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { diffSaleCredit, isSelfGenSetterClearOnly, loadDealSaleCredit, saveDealSaleCredit, SALE_CREDIT_EDIT_ROLES, type SaleCreditActor, type SaleCreditChange } from '@/lib/deal-sale-credit'
import { isSuperAdmin } from '@/lib/super-admin'

export type ConfirmSaleCreditResult = { ok: true } | { ok: false; status: number; error: string; code: 'credit_needed' | 'credit_not_yours' | 'credit_refused' }

export async function confirmSaleCredit(
  admin: SupabaseClient,
  args: { orgId: string; opportunityId: string; actor: SaleCreditActor & { role?: string | null }; input: unknown; /** Judge only, save nothing. */ checkOnly?: boolean }
): Promise<ConfirmSaleCreditResult> {
  const c = args.input && typeof args.input === 'object' ? (args.input as Record<string, unknown>) : null
  if (!c) return { ok: false, status: 400, code: 'credit_needed', error: 'Confirm who gets credit for this sale first.' }
  const id = (v: unknown) => (typeof v === 'string' && v ? v : null)
  const next: SaleCreditChange = {}
  if ('closerUserId' in c) next.closerUserId = id(c.closerUserId)
  if ('setterUserId' in c) next.setterUserId = id(c.setterUserId)
  if (typeof c.isSelfGenerated === 'boolean') next.isSelfGenerated = c.isSelfGenerated
  if (!next.closerUserId) return { ok: false, status: 400, code: 'credit_needed', error: 'Pick who closed this sale.' }
  if (!SALE_CREDIT_EDIT_ROLES.has(String(args.actor.role || '').toLowerCase()) && !isSuperAdmin(args.actor)) {
    const stored = await loadDealSaleCredit(admin, args.orgId, args.opportunityId)
    // Never answered yet and confirmed as "no" is the confirm itself, not a change (it can only lower what the rep is paid).
    const known = stored && { ...stored.credit, isSelfGenerated: stored.credit.isSelfGenerated ?? false }
    const changes = known ? diffSaleCredit(known, next) : next
    if (Object.keys(changes).length > 0 && !(known && isSelfGenSetterClearOnly(known, changes))) {
      return { ok: false, status: 403, code: 'credit_not_yours', error: 'Only an owner or admin can change who gets credit for this sale.' }
    }
  }
  if (args.checkOnly) return { ok: true }
  const saved = await saveDealSaleCredit(admin, { orgId: args.orgId, opportunityId: args.opportunityId, actor: args.actor, next, reason: typeof c.reason === 'string' ? c.reason : null })
  return saved.ok ? { ok: true } : { ok: false, status: saved.status, code: 'credit_refused', error: saved.error }
}
