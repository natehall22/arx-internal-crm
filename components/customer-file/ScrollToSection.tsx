'use client'

import { useEffect } from 'react'

/** An old tab URL (/c/…/job) renders the one page and scrolls to that section once. */
export default function ScrollToSection({ id }: { id: string }) {
  useEffect(() => {
    document.getElementById(id)?.scrollIntoView({ block: 'start' })
  }, [id])
  return null
}
