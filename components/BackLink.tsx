'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'

import { cn } from '@/lib/cn'
import { canGoBackInApp, installHistoryMarker, previousInAppPath } from '@/lib/in-app-history'

/** Today and Dashboard are named by every back link that returns to them ("← Today"), not just "Back". */
export const HOME_PAGES: Record<string, string> = { '/today': 'Today', '/dashboard': 'Dashboard' }

// How many back links a page drew itself, so the app-wide one (BackHome, in Nav) never doubles it.
let own = 0
const watchers = new Set<() => void>()
const count = (d: number) => { own += d; watchers.forEach((f) => f()) }
const watch = (f: () => void) => { watchers.add(f); return () => { watchers.delete(f) } }

/**
 * "← Today" / "← Dashboard" at the top of any page opened from one of them that has no back link of its own (cards, the Needs you
 * list, fix links). Mounted once, by Nav, so a new destination cannot miss it. Nothing on a page reached any other way.
 */
export function BackHome() {
  const pathname = usePathname()
  const ownCount = useSyncExternalStore(watch, () => own, () => 0)
  const [from, setFrom] = useState('')
  useEffect(() => {
    installHistoryMarker(window, document.referrer)
    const prev = previousInAppPath(window.history.state)
    setFrom(typeof prev === 'string' && HOME_PAGES[prev] && !HOME_PAGES[pathname || ''] ? prev : '')
  }, [pathname])
  if (!from || ownCount > 0) return null
  return (
    <div className="px-4 pt-2 sm:px-6 print:hidden">
      <BackLink href={from} label={HOME_PAGES[from]} auto />
    </div>
  )
}

/**
 * The ONE back link. Goes to the previous page of this app when there is one (so it returns to wherever the person
 * came from), otherwise to `href`, the page's sensible parent. Without JavaScript it is a plain link to `href`.
 * The label names the parent until we know it goes back through history, then it says just "Back".
 * `tone="dark"` is only for the dark Sisu hub.
 */
export default function BackLink({ href, label, tone = 'light', className, testId = 'back-link', previousLabels, auto = false }: { href: string; label: string; tone?: 'light' | 'dark'; className?: string; testId?: string; previousLabels?: Record<string, string>; /** BackHome's own copy: not counted as the page's. */ auto?: boolean }) {
  const router = useRouter()
  const pathname = usePathname()
  const [canBack, setCanBack] = useState(false)
  // With `previousLabels`: the name of the page Back returns to, instead of just "Back".
  const [previous, setPrevious] = useState('')

  useEffect(() => {
    // Children's effects run before the layout-level tracker's on a first load: mark the entry here too (idempotent).
    installHistoryMarker(window, document.referrer)
    const prev = previousInAppPath(window.history.state)
    setCanBack(canGoBackInApp({ prev, historyLength: window.history.length, currentPath: pathname || '' }))
    setPrevious(typeof prev === 'string' ? prev : '')
  }, [pathname])

  useEffect(() => {
    if (auto) return
    count(1)
    return () => count(-1)
  }, [auto])

  const named = previousLabels?.[previous] ?? HOME_PAGES[previous]
  const text = canBack ? (named ?? 'Back') : label

  return (
    <Link
      href={href}
      data-testid={testId}
      aria-label={canBack && !named ? 'Back to the previous page' : `Back to ${text}`}
      onClick={(e) => {
        if (!canBack || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        router.back()
      }}
      className={cn(
        'mb-1 inline-flex min-h-[44px] items-center gap-1 text-sm font-semibold hover:underline print:hidden',
        tone === 'dark' ? 'text-brand-100' : 'text-[#2c2c2a]',
        className,
      )}
    >
      <span aria-hidden="true">←</span> {text}
    </Link>
  )
}
