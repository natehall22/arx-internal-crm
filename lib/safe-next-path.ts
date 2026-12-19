/**
 * Where to send a person after sign-in. ONLY a path on this same site: it must start with ONE "/" and may not be
 * "//host", "/\host", carry control characters or a scheme, so a crafted `?next=` can never send anyone to another site.
 * Anything else falls back. Used by the sign-in page, the sign-in POST and `requireAuth({ next })`.
 */
export function safeNextPath(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return fallback
  if (raw[0] !== '/' || raw[1] === '/' || raw[1] === '\\') return fallback
  // Control characters, spaces and backslashes are never in our own paths (browsers rewrite "\" to "/").
  if (/[\u0000-\u0020\u007f\\]/.test(raw)) return fallback
  try {
    const base = 'https://same-site.invalid'
    const u = new URL(raw, base)
    if (u.origin !== base) return fallback
    const out = `${u.pathname}${u.search}${u.hash}`
    // Dot segments can collapse into "//host" ("/..//evil", "/a/../..//evil"): checked again AFTER normalising.
    if (!out.startsWith('/') || out.startsWith('//')) return fallback
    return out
  } catch {
    return fallback
  }
}
