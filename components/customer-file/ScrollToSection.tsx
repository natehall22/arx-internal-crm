'use client'

import { useEffect } from 'react'

/**
 * An old tab URL (/c/…/job) renders the one page and scrolls to that section once. When the URL also carries a #hash that points at
 * something on the page (the header's "N properties" link: /overview#properties), that target wins, so the person lands on the card, not the section top.
 */
export default function ScrollToSection({ id }: { id: string }) {
  useEffect(() => {
    const hash = decodeURIComponent(window.location.hash.slice(1))
    const target = (hash ? document.getElementById(hash) : null) ?? document.getElementById(id)
    target?.scrollIntoView({ block: 'start' })
  }, [id])
  return null
}
