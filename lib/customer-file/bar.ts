import type { FileContext } from '@/lib/customer-file/load'

/**
 * The Customer File's bottom bar: ONE answer for the bar and for the page padding that keeps the last section clear of it.
 * Phone: Notes (when the person has notes access) and/or the next step. From lg up Notes is the side rail, so the bar is only
 * the next step. No Notes and no next step = no bar and no padding. A builder (lib/builder-customer.ts) always has the bar: its step is Add lots.
 */
export function fileBar(ctx: Pick<FileContext, 'tabs' | 'next'>, opts: { builder?: boolean } = {}) {
  const notes = ctx.tabs.includes('notes')
  // A builder's main step is Add lots (BuilderActions), never the homeowner next step.
  const next = !opts.builder && ctx.next && ctx.tabs.includes(ctx.next.tab) ? ctx.next : null
  return { notes, next, builder: !!opts.builder, show: notes || next !== null || !!opts.builder }
}
