import type { FileContext } from '@/lib/customer-file/load'

/**
 * The Customer File's bottom bar: ONE answer for the bar and for the page padding that keeps the last section clear of it.
 * Phone: Notes (when the person has notes access) and/or the next step. From lg up Notes is the side rail, so the bar is only
 * the next step. No Notes and no next step = no bar and no padding.
 */
export function fileBar(ctx: Pick<FileContext, 'tabs' | 'next'>) {
  const notes = ctx.tabs.includes('notes')
  const next = ctx.next && ctx.tabs.includes(ctx.next.tab) ? ctx.next : null
  return { notes, next, show: notes || next !== null }
}
