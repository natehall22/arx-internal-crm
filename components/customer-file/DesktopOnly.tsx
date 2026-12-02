'use client'

import { useEffect, useState } from 'react'

/** Mount children only at desktop width (or, with `below`, only under it), so the rail and the phone's Notes block never both poll. */
export default function DesktopOnly({ children, below = false }: { children: React.ReactNode; below?: boolean }) {
  const [desktop, setDesktop] = useState<boolean | null>(null)
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)')
    const sync = () => setDesktop(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])
  if (desktop === null) return null
  return desktop !== below ? <>{children}</> : null
}
