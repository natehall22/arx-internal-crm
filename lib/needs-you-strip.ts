/**
 * Today's "Needs you" strip (2026-12-22): a short row of counts, each opening the list behind it. Pure and client-safe.
 * The server decides each count and whether this person may see it (lib/today-cards-server.ts `loadNeedsYouStrip`); a count it
 * did not load (not allowed, or the read failed) arrives as null and is not drawn. A zero is not drawn either (nothing needs you).
 *
 * Low stock and equipment service due (2026-12-22) come from Inventory / Equipment: only for a company with that switch on and a
 * person who manages them (lib/equipment.ts `canManageStock`). Not drawn because no source exists yet: jobs waiting on an inspection.
 */
export type NeedsYouStripKey = 'overdue-invoices' | 'margin-under-target' | 'pay-approvals' | 'quote-approvals' | 'ai-drafts' | 'service-due' | 'rig-check' | 'low-stock'
export type NeedsYouStripItem = { key: NeedsYouStripKey; label: string; count: number; href?: string; tone: 'bad' | 'warn' }

type In = { count: number; href?: string } | null | undefined
export type NeedsYouStripInput = {
  overdueInvoices?: In
  marginUnderTarget?: In
  payApprovals?: In
  quoteApprovals?: In
  aiDrafts?: In
  /** Fleet & equipment that needs someone: out of service, a problem, or service / registration / insurance due. `down` = out of service (red). */
  serviceDue?: (NonNullable<In> & { down?: number }) | null
  /** Crews clocked in 30+ minutes without their rig check today (names). */
  rigUnchecked?: { crews: string[]; href?: string } | null
  lowStock?: In
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)

/** In a fixed order (money owed first, then the owner's approvals). Pure. */
export function buildNeedsYouStrip(input: NeedsYouStripInput): NeedsYouStripItem[] {
  const out: NeedsYouStripItem[] = []
  const add = (key: NeedsYouStripKey, v: In, label: (n: number) => string, tone: 'bad' | 'warn') => {
    if (!v || !Number.isFinite(v.count) || v.count <= 0) return
    out.push({ key, label: label(v.count), count: v.count, ...(v.href ? { href: v.href } : {}), tone })
  }
  add('overdue-invoices', input.overdueInvoices, (n) => plural(n, 'Overdue invoice', 'Overdue invoices'), 'bad')
  add('margin-under-target', input.marginUnderTarget, (n) => plural(n, 'Job under margin target', 'Jobs under margin target'), 'warn')
  add('pay-approvals', input.payApprovals, (n) => plural(n, 'Pay line waiting for approval', 'Pay lines waiting for approval'), 'warn')
  add('quote-approvals', input.quoteApprovals, (n) => plural(n, 'Quote approval on hold', 'Quote approvals on hold'), 'warn')
  add('ai-drafts', input.aiDrafts, (n) => plural(n, 'AI draft to approve', 'AI drafts to approve'), 'warn')
  add('service-due', input.serviceDue, (n) => plural(n, 'Equipment needs you', 'Equipment items need you'), (input.serviceDue?.down ?? 0) > 0 ? 'bad' : 'warn')
  const late = input.rigUnchecked?.crews ?? []
  if (late.length > 0) out.push({ key: 'rig-check', label: late.length === 1 ? `${late[0]} hasn’t checked their rig` : `${late.length} crews haven’t checked their rig`, count: late.length, ...(input.rigUnchecked?.href ? { href: input.rigUnchecked.href } : {}), tone: 'warn' })
  add('low-stock', input.lowStock, (n) => plural(n, 'Item low on stock', 'Items low on stock'), 'warn')
  return out
}

export const needsYouTotal = (items: readonly NeedsYouStripItem[]): number => items.reduce((t, i) => t + i.count, 0)
