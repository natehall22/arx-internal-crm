'use client'

import { useEffect } from 'react'

/**
 * `?from=signin` is a one-time flag (lib/whats-new-landing.ts). Once Today has shown, take it out of the address, so a reload or
 * a bookmark never lands on What's new without a sign-in.
 */
export default function ForgetSignInFlag() {
  useEffect(() => {
    const url = new URL(window.location.href)
    url.searchParams.delete('from')
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
  }, [])
  return null
}
