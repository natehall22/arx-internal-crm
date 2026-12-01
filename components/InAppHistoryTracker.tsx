'use client'

import { useEffect, useRef } from 'react'
import { usePathname } from 'next/navigation'

import { noteInAppNavigation, notePop } from '@/lib/in-app-history'

/** Counts in-app page changes so BackLink knows whether "back" stays inside the app. Renders nothing. */
export default function InAppHistoryTracker() {
  const pathname = usePathname()
  const first = useRef(true)

  useEffect(() => {
    const onPop = () => notePop()
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    noteInAppNavigation()
  }, [pathname])

  return null
}
