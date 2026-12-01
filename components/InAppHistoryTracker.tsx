'use client'

import { useEffect } from 'react'

import { installHistoryMarker } from '@/lib/in-app-history'

/** Marks every history entry with the page before it, so BackLink knows whether "back" stays inside the app. Renders nothing. */
export default function InAppHistoryTracker() {
  useEffect(() => {
    installHistoryMarker(window, document.referrer)
  }, [])
  return null
}
