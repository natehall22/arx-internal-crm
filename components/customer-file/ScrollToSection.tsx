'use client'

import { useEffect } from 'react'

import { holdInView } from '@/lib/client/hold-in-view'

export { HOLD_MS } from '@/lib/client/hold-in-view'

/**
 * A link that names a spot in the file (a section's own URL, or a #hash such as /overview#properties) lands on it; the #hash wins.
 * Parts above load after the first scroll, so the spot is held until the person scrolls, taps or types, or HOLD_MS passes.
 * With no `id`, only a #hash is followed: a plain open stays at the top. A `?fix=` address is left to FixSpotlight after one scroll.
 */
export default function ScrollToSection({ id }: { id?: string }) {
  useEffect(() => {
    let hash = window.location.hash.slice(1)
    try {
      hash = decodeURIComponent(hash)
    } catch {
      hash = '' // a malformed #%E0: ignore it, scroll to the section
    }
    if (!hash && !id) return
    const find = () => (hash ? document.getElementById(hash) : null) ?? (id ? document.getElementById(id) : null)
    return holdInView(find, { once: new URLSearchParams(window.location.search).has('fix') })
  }, [id])
  return null
}
