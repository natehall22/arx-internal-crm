'use client'

import { useEffect, useRef, useState } from 'react'

import { Skeleton } from '@/components/ui'

/**
 * Mounts an open section's body only when it comes near the screen, so its own reads do not all start with the page.
 * `eager` = the address asked for this section; a #hash or ?fix= names a spot that must exist, so those mount at once too.
 */
export default function WhenSeen({ eager = false, children }: { eager?: boolean; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(false)
  const show = eager || seen
  useEffect(() => {
    if (show) {
      // Stays mounted after the address stops asking for it.
      if (!seen) setSeen(true)
      return
    }
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined' || window.location.hash || new URLSearchParams(window.location.search).has('fix')) {
      setSeen(true)
      return
    }
    const mount = () => setSeen(true)
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) mount() }, { rootMargin: '200px' })
    io.observe(el)
    window.addEventListener('hashchange', mount)
    return () => {
      io.disconnect()
      window.removeEventListener('hashchange', mount)
    }
  }, [show, seen])
  return <div ref={ref}>{show ? children : <Skeleton className="h-40 w-full" />}</div>
}
