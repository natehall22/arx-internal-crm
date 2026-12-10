'use client'

import { useEffect } from 'react'

/**
 * An old tab URL (/c/…/job) renders the one page and scrolls to that section once. When the URL also carries a #hash that points at
 * something on the page (the header's "N properties" link: /overview#properties), that target wins, so the person lands on the card, not the section top.
 */
export default function ScrollToSection({ id }: { id: string }) {
  useEffect(() => {
    let hash = window.location.hash.slice(1)
    try {
      hash = decodeURIComponent(hash)
    } catch {
      hash = '' // a malformed #%E0: ignore it, scroll to the section
    }
    const target = (hash ? document.getElementById(hash) : null) ?? document.getElementById(id)
    target?.scrollIntoView({ block: 'start' })
  }, [id])
  return null
}
