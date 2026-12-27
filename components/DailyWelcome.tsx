'use client'

import { usePathname } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog'
import { fetchEffectivePermissions, navBrandingFromEffectivePermissions } from '@/hooks/useOrgFeatures'
import { welcomeHiddenOnPath, type WelcomePayload } from '@/lib/daily-welcome'

type Company = { name: string; logoHref: string | null }

/** Re-ask after the tab has been in the background this long (a tab left open overnight still greets the next morning). */
const RECHECK_AFTER_MS = 30 * 60 * 1000

const LOGO_TILE = '-order-2 mx-auto mb-1 flex h-20 w-20 items-center justify-center rounded-ui border border-surface-line bg-white p-2' // ui-ok: the owner's design frames the logo in a white tile; not a card

/** The card itself (also rendered by the dev harness). The company's own name and logo only; never another company's. */
export function DailyWelcomeCard({ welcome, company, open, onOpenChange }: { welcome: WelcomePayload; company: Company | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const startRef = useRef<HTMLButtonElement>(null)
  const [logoFailed, setLogoFailed] = useState(false)
  const heading = welcome.firstName ? `${welcome.greeting}, ${welcome.firstName}` : welcome.greeting
  const cite = !welcome.quote.author ? null : welcome.quote.reference ? `${welcome.quote.author} (${welcome.quote.reference})` : welcome.quote.author
  const logo = company?.logoHref && !logoFailed ? company.logoHref : null
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={heading}
        titleClassName="font-serif text-[1.875rem] font-semibold leading-tight text-ink sm:text-[2.125rem]"
        // Centered card on every screen (the owner's design), not the kit's phone bottom sheet: it is short and has no form.
        className="inset-auto left-1/2 top-1/2 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 gap-2 rounded-ui px-6 pb-6 pt-7 text-center sm:max-w-md sm:pb-6"
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          startRef.current?.focus()
        }}
        data-testid="daily-welcome"
      >
        <DialogClose
          aria-label="Close"
          className="absolute right-2 top-2 inline-flex min-h-tap min-w-tap items-center justify-center rounded-full text-ink hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600"
        >
          <svg aria-hidden="true" className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.25} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </DialogClose>
        {/* Shown above the heading; the heading stays first for screen readers. */}
        {logo ? (
          <div className={LOGO_TILE}>
            <img src={logo} alt="" className="max-h-full max-w-full object-contain" onError={() => setLogoFailed(true)} />
          </div>
        ) : null}
        {company?.name ? <p className="-order-1 text-ui-sm font-semibold uppercase tracking-[0.18em] text-brand-800">{company.name}</p> : null}
        <p className="text-ui-base text-ink">{welcome.dateLabel}</p>
        <figure className="mx-auto mt-3 max-w-sm border-t border-surface-line pt-4">
          <blockquote className="font-serif text-ui-lg italic leading-relaxed text-ink">“{welcome.quote.text}”</blockquote>
          {cite ? <figcaption className="mt-2 text-ui-sm font-semibold text-ink">— {cite}</figcaption> : null}
        </figure>
        <DialogClose asChild>
          <Button ref={startRef} size="lg" className="mt-4 w-full">
            Start my day
          </Button>
        </DialogClose>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Root-layout mount (inside SessionOnly): after the page has loaded, asks once whether today's welcome is due for this person
 * (/api/me/welcome; the server decides: company switch, company day, already shown on another device, support session).
 * If it is, shows the card once no blocking prompt is up, and stamps today as soon as it is on screen, so another tab or device
 * does not show it again. Closes on X,
 * Start my day, Escape or a tap on the backdrop. Any failure just means no card.
 */
export default function DailyWelcome() {
  const pathname = usePathname()
  const hidden = welcomeHiddenOnPath(pathname)
  const [welcome, setWelcome] = useState<WelcomePayload | null>(null)
  const [company, setCompany] = useState<Company | null>(null)
  const [open, setOpen] = useState(false)
  const lastCheckAt = useRef(0)
  const busy = useRef(false)
  const stamped = useRef(false)

  const check = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    lastCheckAt.current = Date.now()
    try {
      const res = await fetch('/api/me/welcome', { cache: 'no-store' })
      const j = res.ok ? await res.json() : null
      if (!j?.show || !j.welcome) return
      stamped.current = false
      const perms = await fetchEffectivePermissions().catch(() => null)
      const b = perms?.ok ? navBrandingFromEffectivePermissions(perms.data) : null
      setCompany(b ? { name: b.name, logoHref: b.logoHref } : null)
      setWelcome(j.welcome as WelcomePayload)
      // The stamp is written only once the card is actually on screen (effect below), never just because it was due.
    } catch {
      /* no card */
    } finally {
      busy.current = false
    }
  }, [])

  // First check once the page itself has loaded (never competes with the page's own requests).
  useEffect(() => {
    if (hidden || lastCheckAt.current) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const go = () => {
      timer = setTimeout(() => void check(), 500)
    }
    if (document.readyState === 'complete') go()
    else window.addEventListener('load', go, { once: true })
    return () => {
      window.removeEventListener('load', go)
      if (timer) clearTimeout(timer)
    }
  }, [hidden, check])

  // Open only while no blocking prompt (the escalated appointment-feedback modal, `data-blocking-prompt`) is up; wait for it to close.
  useEffect(() => {
    if (hidden || !welcome || open || stamped.current) return
    const blocked = () => Boolean(document.querySelector('[data-blocking-prompt]'))
    if (!blocked()) {
      setOpen(true)
      return
    }
    const timer = setInterval(() => {
      if (!blocked()) {
        clearInterval(timer)
        setOpen(true)
      }
    }, 2000)
    return () => clearInterval(timer)
  }, [hidden, welcome, open])

  // Shown on screen → remember today for this person on every device (once).
  useEffect(() => {
    if (!open || hidden || stamped.current) return
    stamped.current = true
    void fetch('/api/me/welcome', { method: 'POST', keepalive: true }).catch(() => undefined)
  }, [open, hidden])

  // A tab brought back after a long while (the next morning) asks again.
  useEffect(() => {
    if (hidden) return
    const onVisible = () => {
      if (document.visibilityState === 'visible' && lastCheckAt.current && Date.now() - lastCheckAt.current > RECHECK_AFTER_MS) void check()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [hidden, check])

  if (hidden || !welcome) return null
  return <DailyWelcomeCard welcome={welcome} company={company} open={open} onOpenChange={setOpen} />
}
