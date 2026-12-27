/**
 * Month-cell chips for the All work calendar (pure, client-safe): "<development or customer> · <what>" (the screen colors its edge),
 * at most `max` per day, then "+N more" (which opens that day's list).
 */

type ChipSource = { kind: string; title: string; community?: string | null; customerName: string | null; subtitle: string | null }

/** "Oak Ridge · Weekly mowing": the development, else the customer, else the address; then what the work is. */
export function chipTitle(i: ChipSource): string {
  const who = i.community?.trim() || i.customerName?.trim() || i.subtitle?.trim() || ''
  return who ? `${who} · ${i.title}` : i.title
}

export const MONTH_CHIPS_MAX = 4

/** The first `max` items of a day and how many more there are (never hides an item silently: the caller shows "+N more"). One over shows too: "+1 more" takes the line the item would. */
export function chipsForDay<T>(items: readonly T[], max: number = MONTH_CHIPS_MAX): { shown: T[]; more: number } {
  const n = Math.max(0, Math.floor(max))
  const take = n && items.length === n + 1 ? n + 1 : n
  return { shown: items.slice(0, take), more: Math.max(0, items.length - take) }
}
