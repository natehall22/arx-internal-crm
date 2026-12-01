'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'

import { cn } from '@/lib/cn'
import { canGoBackInApp, installHistoryMarker, previousInAppPath } from '@/lib/in-app-history'

/**
 * The ONE back link. Goes to the previous page of this app when there is one (so it returns to wherever the person
 * came from), otherwise to `href`, the page's sensible parent. Without JavaScript it is a plain link to `href`.
 * The label names the parent until we know it goes back through history, then it says just "Back".
 * `tone="dark"` is only for the dark Sisu hub.
 */
export default function BackLink({ href, label, tone = 'light', className, testId = 'back-link' }: { href: string; label: string; tone?: 'light' | 'dark'; className?: string; testId?: string }) {
  const router = useRouter()
  const pathname = usePathname()
  const [canBack, setCanBack] = useState(false)

  useEffect(() => {
    // Children's effects run before the layout-level tracker's on a first load: mark the entry here too (idempotent).
    installHistoryMarker(window, document.referrer)
    setCanBack(canGoBackInApp({ prev: previousInAppPath(window.history.state), historyLength: window.history.length, currentPath: pathname || '' }))
  }, [pathname])

  return (
    <Link
      href={href}
      data-testid={testId}
      aria-label={canBack ? 'Back to the previous page' : `Back to ${label}`}
      onClick={(e) => {
        if (!canBack || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        router.back()
      }}
      className={cn(
        'mb-1 inline-flex min-h-[44px] items-center gap-1 text-sm font-semibold hover:underline',
        tone === 'dark' ? 'text-indigo-200' : 'text-[#2c2c2a]',
        className,
      )}
    >
      <span aria-hidden="true">←</span> {canBack ? 'Back' : label}
    </Link>
  )
}
