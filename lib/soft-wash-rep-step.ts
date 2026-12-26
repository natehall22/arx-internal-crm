/**
 * The rep's part of "Sign here on my phone" (door soft wash), handed from the canvass sheet to the `/q` page in the SAME tab's
 * sessionStorage (never the URL: no customer email or location in a link, a log or a referrer). Client-only helpers.
 * The server re-checks everything at signing (lib/soft-wash-in-person.ts); this only saves typing.
 */
export type RepStep = {
  email: string
  phone: string | null
  gps: { lat: number; lng: number; accuracyM: number | null } | null
  /** Masked email for the code line ("p•••@example.com"). */
  sentTo: string
}

/** Cleared at sign-out with the rest of what canvass leaves on a phone (lib/canvass-device.ts). */
export const REP_STEP_PREFIX = 'softwash-inperson:'
const slot = (token: string) => `${REP_STEP_PREFIX}${token}`

export function saveRepStep(token: string, step: RepStep): void {
  try {
    sessionStorage.setItem(slot(token), JSON.stringify(step))
  } catch {
    /* private mode: the page asks to start again */
  }
}

export function readRepStep(token: string): RepStep | null {
  try {
    const raw = sessionStorage.getItem(slot(token))
    const v = raw ? (JSON.parse(raw) as Partial<RepStep>) : null
    if (!v || typeof v.email !== 'string') return null
    return { email: v.email, phone: typeof v.phone === 'string' ? v.phone : null, gps: v.gps ?? null, sentTo: typeof v.sentTo === 'string' ? v.sentTo : '' }
  } catch {
    return null
  }
}

export function clearRepStep(token: string): void {
  try {
    sessionStorage.removeItem(slot(token))
  } catch {
    /* nothing to clear */
  }
}

/** The quote link's token, from the `/q/<token>` URL the sale answered with. */
export function tokenFromQuoteUrl(url: string): string {
  const m = /\/q\/([^/?#]+)/.exec(url)
  return m ? m[1] : ''
}
