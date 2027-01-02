/** "My prize": the one prize a person is chasing, kept on the phone (client-safe; a browser that refuses storage just forgets). */
const KEY = 'capitol:sisu:my-prize'

export function readChase(): string | null {
  try {
    return window.localStorage.getItem(KEY)
  } catch {
    return null
  }
}
export function writeChase(id: string): void {
  try {
    window.localStorage.setItem(KEY, id)
  } catch {
    // Private mode: it holds for this visit only.
  }
}

/** The picked prize, else the one they can ask for, else the next one up, else the first. */
export function chasedPrize<T extends { id: string }>(items: readonly T[], picked: string | null, canGetId?: string | null, nextId?: string | null): T | null {
  const by = (id?: string | null) => (id ? items.find((i) => i.id === id) : undefined)
  return by(picked) ?? by(canGetId) ?? by(nextId) ?? items[0] ?? null
}
