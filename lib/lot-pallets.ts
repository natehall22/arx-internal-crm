/**
 * Pallets used on a lot job (pure, client-safe; the database side is lib/lot-pallets-db.ts). RECORD ONLY: sold quantity is the sum of
 * the lot's live `pallet` work lines, used is what the crew actually laid. Nothing here touches a price, an invoice or a commission.
 */
export const MAX_PALLETS_USED = 10_000
export const MAX_PALLETS_NOTE = 300

export type PalletsInput = { used: number; note: string | null }
export type PalletsParse = { ok: true; value: PalletsInput } | { ok: false; status: 400; error: string }

/** Validate a request body: a count of pallets (0 allowed, two decimals at most) and an optional short note. */
export function parsePalletsUsed(body: unknown): PalletsParse {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const raw = typeof b.used === 'number' && Number.isFinite(b.used) ? String(b.used) : b.used
  if (typeof raw !== 'string' || !/^\d{1,5}(\.\d{1,2})?$/.test(raw.trim())) return { ok: false, status: 400, error: 'Enter how many pallets were used (0 or more, two decimals at most)' }
  const n = Number(raw.trim())
  if (n > MAX_PALLETS_USED) return { ok: false, status: 400, error: 'Enter how many pallets were used (0 or more, two decimals at most)' }
  const hundredths = Math.round(n * 100)
  if (b.note != null && typeof b.note !== 'string') return { ok: false, status: 400, error: 'The note is not valid' }
  const note = typeof b.note === 'string' ? b.note.trim() : ''
  if (note.length > MAX_PALLETS_NOTE) return { ok: false, status: 400, error: `Keep the note under ${MAX_PALLETS_NOTE} letters` }
  return { ok: true, value: { used: hundredths / 100, note: note || null } }
}

/** Who may record it: the office (jobs:edit) on any visible lot, or a crew link on a stop assigned to that crew. Nobody else. */
export function mayLogPallets(who: { kind: 'office'; canEdit: boolean } | { kind: 'crew'; assigned: boolean }): boolean {
  return who.kind === 'office' ? who.canEdit : who.assigned
}

/** Pure: pallets sold on a lot = live lines sold by the pallet (the automatic small-order charge is "each", never counted). */
export function soldPallets(lines: ReadonlyArray<{ unit: string | null; qty: number }>): number {
  const sum = lines.reduce((t, l) => ((l.unit ?? '').trim().toLowerCase() === 'pallet' ? t + Number(l.qty) : t), 0)
  return Math.round(sum * 100) / 100
}

const fmt = (n: number) => String(Math.round(n * 100) / 100)

/** "+2" / "-1.5" / "same as sold" (used minus sold). */
export function palletsDiffText(sold: number, used: number): string {
  const d = Math.round((used - sold) * 100) / 100
  return d === 0 ? 'same as sold' : `${d > 0 ? '+' : '-'}${fmt(Math.abs(d))}`
}

export type LotPallets = {
  /** Migration applied: when false the field is hidden everywhere. */
  ready: boolean
  sold: number
  used: number | null
  note: string | null
  byLabel: string | null
  /** ISO instant; formatted in the company zone by the screen. */
  at: string | null
}

/** One line for the office: "Scope: 10 pallets · Used: 12 (+2)" or "Scope: 10 pallets · Used: not entered". */
export function palletsSummary(p: Pick<LotPallets, 'sold' | 'used'>): string {
  const sold = `Scope: ${fmt(p.sold)} ${p.sold === 1 ? 'pallet' : 'pallets'}`
  return p.used == null ? `${sold} · Used: not entered` : `${sold} · Used: ${fmt(p.used)} (${palletsDiffText(p.sold, p.used)})`
}
