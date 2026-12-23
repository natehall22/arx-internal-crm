'use client'

import { DEFAULT_TIMEZONE } from '@/lib/timezone'

/** Bits shared by the rep store (StoreClient) and Manage store (StoreManageClient). Display only: no points math here. */

export const STATUS_WORDS: Record<string, string> = { requested: 'Waiting', approved: 'Approved', handed_out: 'Delivered', declined: 'Declined', cancelled: 'Cancelled' }
const STATUS_TONE: Record<string, string> = {
  requested: 'border-amber-300 bg-amber-50 text-amber-950',
  approved: 'border-blue-300 bg-blue-50 text-blue-950',
  handed_out: 'border-emerald-300 bg-emerald-50 text-emerald-950',
  declined: 'border-red-300 bg-red-50 text-red-900',
  cancelled: 'border-surface-line bg-gray-100 text-ink',
}

export const card = 'look-card rounded-ui border border-surface-line bg-white p-4 shadow-sm'
export const input = 'mt-1 block min-h-[44px] w-full rounded-ui border border-surface-line bg-white px-3 text-base text-ink'
export const primaryBtn = 'look-btn-primary min-h-[44px] rounded-ui bg-brand-700 px-4 text-base font-semibold text-white disabled:bg-gray-200 disabled:text-ink'
export const secondaryBtn = 'look-btn-secondary min-h-[44px] rounded-ui border border-surface-line bg-white px-4 text-base font-semibold text-ink disabled:bg-gray-200 disabled:text-ink'

export const pts = (n: number) => (Number(n) || 0).toLocaleString('en-US')

/** What a request cost: its points, or "Heat win" for a prize won in a heat (no points; lib/sisu-heat-prize.ts). */
export function redemptionCostLabel(points: number | string): string {
  const n = Number(points) || 0
  return n > 0 ? `${pts(n)} pts` : 'Heat win'
}

export function StatusChip({ status }: { status: string }) {
  return <span className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-1 text-sm font-semibold ${STATUS_TONE[status] ?? STATUS_TONE.cancelled}`}>{STATUS_WORDS[status] ?? status}</span>
}

/** A prize's picture, or a gift tile with its first letter when there is none. `className` sets the size. */
export function PrizeImage({ url, name, className }: { url?: string | null; name: string; className: string }) {
  if (url) return <img src={url} alt="" loading="lazy" className={`${className} bg-gray-100 object-cover`} />
  return (
    <div aria-hidden="true" className={`${className} flex items-center justify-center bg-gradient-to-br from-amber-50 to-amber-200 text-amber-950`}>
      <svg className="h-1/2 max-h-12 w-1/2 max-w-12" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <title>{name}</title>
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 8v13m0-13V6a2 2 0 112 2h-2zm0 0V5.5A2.5 2.5 0 109.5 8H12zm-7 4h14M5 12a2 2 0 110-4h14a2 2 0 110 4M5 12v7a2 2 0 002 2h10a2 2 0 002-2v-7" />
      </svg>
    </div>
  )
}

export const shortDate = (iso: string, timeZone?: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: timeZone || DEFAULT_TIMEZONE }).format(new Date(iso))

/** One key per intent: a double tap or a retry after a lost answer sends the same one. */
export const newRequestKey = (): string => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`)

/**
 * The key for a tap that writes `what`: the same key only while `what` is unchanged (a retry after a lost answer), a new
 * one as soon as the person, amount or reason differs, so a changed retry is never answered by the earlier write.
 */
export function keyFor(prev: { what: string; key: string } | null, what: string): { what: string; key: string } {
  return prev && prev.what === what ? prev : { what, key: newRequestKey() }
}

/** POST to the store. `ok` false carries the server's plain words; `lost` = no answer (keep the same key and retry). */
export async function postStore(body: Record<string, unknown>): Promise<{ ok: boolean; lost?: boolean; error?: string; id?: string }> {
  try {
    const res = await fetch('/api/sisu/store', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const json = await res.json().catch(() => ({}))
    return res.ok ? { ok: true, id: json.id } : { ok: false, lost: res.status >= 500, error: json.error || 'Not done' }
  } catch {
    return { ok: false, lost: true, error: 'No answer. Check your signal and try again.' }
  }
}
