/** First string that looks like an email; use for auth.users vs public.users fallbacks. */
export function pickValidEmail(
  ...candidates: (string | null | undefined)[]
): string | null {
  for (const c of candidates) {
    if (typeof c === 'string') {
      const t = c.trim()
      if (t.includes('@')) return t
    }
  }
  return null
}

/** The address "Send schedule" emails a crew at: the scheduling address, else the crew's own. null = can't be emailed. */
export const crewSendEmail = (sub: { scheduling_email?: string | null; email?: string | null }): string | null => pickValidEmail(sub.scheduling_email) ?? pickValidEmail(sub.email)
