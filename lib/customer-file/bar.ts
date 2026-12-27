import { builderLeadsFile, type BuilderState } from '@/lib/builder-customer'
import type { FileContext } from '@/lib/customer-file/load'

/**
 * The Customer File's bottom bar: ONE answer for the bar and for the page padding that keeps the last section clear of it.
 * Phone: Notes (when the person has notes access) and/or the next step. From lg up Notes is the side rail, so the bar is only
 * the next step. No Notes and no next step = no bar and no padding. A builder who may add lots (lib/builder-customer.ts) always has the bar.
 */
export function fileBar(ctx: Pick<FileContext, 'tabs' | 'next' | 'nextLater'>, opts: { builderActions?: boolean; builderLeads?: boolean } = {}) {
  const notes = ctx.tabs.includes('notes')
  // A builder's deal with no pipeline of its own leads with Add lots (BuilderActions), never the homeowner next step; a deal that has
  // its own pipeline keeps its next step and Add lots sits beside it.
  const next = !opts.builderLeads && ctx.next && ctx.tabs.includes(ctx.next.tab) ? ctx.next : null
  return { notes, next, builderActions: !!opts.builderActions, show: notes || next !== null || (!opts.builderLeads && !!ctx.nextLater) || !!opts.builderActions }
}

/** The bar options for a builder file: the header and the layout padding ask the same question. Null builder = the homeowner bar. */
export function builderBarOpts(ctx: Pick<FileContext, 'proposalCount' | 'signedContract' | 'job'> & { hasAppointment?: boolean }, builder: BuilderState | null) {
  return { builderActions: !!builder?.lots, builderLeads: builderLeads(ctx, builder) }
}

/** The lots path replaces the deal's own steps only for a builder who HAS Add lots (read-only and field viewers keep the normal next step) and whose deal has no pipeline yet. */
export function builderLeads(ctx: Pick<FileContext, 'proposalCount' | 'signedContract' | 'job'> & { hasAppointment?: boolean }, builder: BuilderState | null): boolean {
  return !!builder?.lots && builderLeadsFile(ctx)
}
