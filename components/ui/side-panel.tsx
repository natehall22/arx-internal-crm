'use client'

/**
 * THE record panel: a column on the far right (full screen on a phone). No dark scrim: the list behind stays visible and
 * clickable. One panel at a time. Every drawer in the app is this component; do not build another.
 */
import * as React from 'react'
import Link from 'next/link'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { ChevronRight, Maximize2, X } from 'lucide-react'
import { useSearchParams } from 'next/navigation'

import { Button, buttonVariants } from '@/components/ui/button'
import { propertyMapHref } from '@/lib/properties'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Named, useBoxColors } from '@/components/ui/box-symbol'
import { MEANING_TINT, meaningFor, type Meaning } from '@/lib/company-look'
import { createPanelGuard, panelUrl, parsePanelState, type PanelGuard, type PanelState } from '@/lib/side-panel'

const askDiscard = () =>
  confirmDialog({ title: 'Discard unsaved changes?', description: 'What you typed here has not been saved.', confirmLabel: 'Discard', cancelLabel: 'Keep editing', destructive: true })

const GuardContext = React.createContext<PanelGuard | null>(null)
const CloseContext = React.createContext<(() => void) | null>(null)

/** A form inside a panel reports unsaved changes with this. Outside a panel it does nothing. */
export function useSidePanelDirty(dirty: boolean) {
  const guard = React.useContext(GuardContext)
  const key = React.useId()
  React.useEffect(() => {
    guard?.set(key, dirty)
    return () => guard?.set(key, false)
  }, [guard, key, dirty])
}

/** Marks a history entry this hook pushed, so closing can go Back instead of leaving a second entry behind. */
const PUSHED = 'arxSidePanel'

/** Change the address in place, keeping what an open panel needs to close with Back. */
export function replaceAddress(url: string) {
  window.history.replaceState(window.history.state?.[PUSHED] ? { [PUSHED]: true } : null, '', url)
}

/** Panel state from the URL (?open=&tab=), with the unsaved-changes question on every way of leaving, Back included. */
export function useSidePanelUrl() {
  const params = useSearchParams()
  const wanted = parsePanelState(params)
  const [shown, setShown] = React.useState<PanelState>(wanted)
  const shownRef = React.useRef(shown)
  shownRef.current = shown
  const [guard] = React.useState(createPanelGuard)

  const write = (state: PanelState, how: 'push' | 'replace') => {
    const url = panelUrl(window.location.pathname, window.location.search, state)
    if (how === 'push') window.history.pushState({ [PUSHED]: true }, '', url)
    else replaceAddress(url)
  }

  // The URL moved by itself (Back / Forward, or a shared link): follow it, asking first when something is unsaved.
  React.useEffect(() => {
    const now = shownRef.current
    if (now.id === wanted.id && now.tab === wanted.tab) return
    let live = true
    void guard.confirmLeave(askDiscard).then((ok) => {
      if (!live) return
      if (ok) setShown({ id: wanted.id, tab: wanted.tab })
      else write(now, 'push')
    })
    return () => {
      live = false
    }
  }, [wanted.id, wanted.tab, guard])

  const go = async (state: PanelState) => {
    if (!(await guard.confirmLeave(askDiscard))) return
    const openNow = shownRef.current.id
    shownRef.current = state
    setShown(state)
    if (!state.id && window.history.state?.[PUSHED]) window.history.back()
    else write(state, state.id && !openNow ? 'push' : 'replace')
  }

  return {
    id: shown.id,
    tab: shown.tab,
    guard,
    open: (id: string) => (id === shownRef.current.id ? undefined : void go({ id, tab: null })),
    setTab: (tab: string) => void go({ id: shownRef.current.id, tab }),
    close: () => void go({ id: null, tab: null }),
  }
}

/** A plain click opens the panel; ctrl / cmd / shift / middle click keep the link's own behaviour (new tab). */
export function openInPanel(open: () => void) {
  return (e: React.MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    open()
  }
}

/** Phones: the panel is the whole screen (Tailwind `sm` and down). */
const COVERS_SCREEN = '(max-width: 639px)'

/**
 * While the panel covers the screen, what is behind it cannot be focused, tapped, scrolled or read aloud (`inert` does the
 * focus trap). Wider screens stay as they are: the list is meant to be used. Done by hand so turning a phone does not remount
 * the panel and lose what was typed.
 */
function useCoverScreen(node: HTMLElement | null, suspended: boolean) {
  const [covers, setCovers] = React.useState(false)
  React.useEffect(() => {
    const query = window.matchMedia?.(COVERS_SCREEN)
    if (!query) return
    const update = () => setCovers(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  React.useEffect(() => {
    // suspended = a window of the caller's own is on top, and it lives in the page behind.
    if (!node || !covers || suspended) return
    const behind = Array.from(document.body.children).filter(
      (el) => !el.contains(node) && !el.hasAttribute('inert') && !el.matches('[aria-live], [role="status"], [role="alert"], script, style')
    )
    behind.forEach((el) => el.setAttribute('inert', ''))
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      behind.forEach((el) => el.removeAttribute('inert'))
      document.body.style.overflow = overflow
    }
  }, [node, covers, suspended])
  return covers && !suspended
}

// One panel at a time: a panel that opens asks the one already open to close (which respects its unsaved changes).
let openPanel: { key: string; close: () => Promise<boolean> } | null = null

export type SidePanelTab = { value: string; label: string; content: React.ReactNode }

type Props = {
  open: boolean
  onClose: () => void
  title: React.ReactNode
  breadcrumb?: React.ReactNode
  /** Status pill. */
  status?: React.ReactNode
  fullPageHref?: string
  tabs?: SidePanelTab[]
  tab?: string | null
  onTabChange?: (tab: string) => void
  /** Body when there are no tabs. */
  children?: React.ReactNode
  /** From useSidePanelUrl; left out = the panel keeps its own. */
  guard?: PanelGuard
  /** Changes when the panel shows another record: focus moves back into the panel. */
  recordKey?: string
  /** Where focus goes on close (the row). Left out, or not found = whatever had focus when the panel opened. */
  returnFocusSelector?: string
  /** A window of the caller's own sits on top: Escape belongs to it. */
  ignoreEscape?: boolean
  /** No title band: the close button floats over the body's top right (the body draws its own heading; `title` is read aloud only). */
  floatingClose?: boolean
}

export function SidePanel({ open, onClose, title, breadcrumb, status, fullPageHref, tabs, tab, onTabChange, children, guard: givenGuard, recordKey, returnFocusSelector, ignoreEscape, floatingClose }: Props) {
  const [ownGuard] = React.useState(createPanelGuard)
  const guard = givenGuard ?? ownGuard
  const contentRef = React.useRef<HTMLDivElement | null>(null)
  const opener = React.useRef<HTMLElement | null>(null)
  const selector = React.useRef(returnFocusSelector)
  if (open) selector.current = returnFocusSelector
  const me = React.useId()
  const [node, setNode] = React.useState<HTMLDivElement | null>(null)
  const attach = React.useCallback((el: HTMLDivElement | null) => {
    contentRef.current = el
    setNode(el)
  }, [])
  const covering = useCoverScreen(node, Boolean(ignoreEscape))

  const requestClose = React.useCallback(async () => {
    if (!(await guard.confirmLeave(askDiscard))) return false
    onClose()
    return true
  }, [guard, onClose])
  const closeRef = React.useRef(requestClose)
  closeRef.current = requestClose

  React.useEffect(() => {
    if (!open) return
    const previous = openPanel
    const mine = { key: me, close: () => closeRef.current() }
    openPanel = mine
    if (previous && previous.key !== me) void previous.close().then((ok) => { if (!ok) void mine.close() })
    // The page makes room on wide screens so the list is beside the panel, not under it (globals.css).
    document.documentElement.setAttribute('data-side-panel', me)
    const warn = (e: BeforeUnloadEvent) => {
      if (guard.isDirty()) e.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('beforeunload', warn)
      if (openPanel === mine) openPanel = null
      if (document.documentElement.getAttribute('data-side-panel') === me) document.documentElement.removeAttribute('data-side-panel')
    }
  }, [open, me, guard])

  React.useEffect(() => {
    if (open && recordKey) contentRef.current?.focus()
  }, [open, recordKey])

  const active = tabs?.find((t) => t.value === tab)?.value ?? tabs?.[0]?.value
  const closeButton = (
    <button type="button" aria-label="Close" onClick={() => void requestClose()} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-ui text-ink hover:bg-surface-subtle">
      <X aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} />
    </button>
  )
  const header = floatingClose ? (
    <div className="absolute right-3 top-3 z-20 rounded-ui bg-surface bg-theme-card">
      <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
      <DialogPrimitive.Description className="sr-only">Details</DialogPrimitive.Description>
      {closeButton}
    </div>
  ) : (
    <div className="shrink-0 px-4 pt-3 sm:px-6 sm:pt-5">
      {breadcrumb ? <div className="text-ui-sm text-ink">{breadcrumb}</div> : null}
      <div className="flex items-start gap-2">
        <DialogPrimitive.Title className="min-w-0 flex-1 text-balance break-words py-1 text-xl font-semibold tracking-tight text-theme-heading sm:text-2xl">{title}</DialogPrimitive.Title>
        {closeButton}
      </div>
      <DialogPrimitive.Description className="sr-only">Details</DialogPrimitive.Description>
      {status || fullPageHref ? (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          {status}
          {fullPageHref ? (
            <Link
              href={fullPageHref}
              onClick={(e) => {
                if (!guard.isDirty()) return
                e.preventDefault()
                void guard.confirmLeave(askDiscard).then((ok) => { if (ok) window.location.assign(fullPageHref) })
              }}
              className={buttonVariants({ variant: 'secondary', className: 'gap-2' })}
            >
              <Maximize2 aria-hidden="true" className="h-4 w-4" strokeWidth={2} />
              Open full page
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  )
  const body = 'side-panel-body flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-4 py-5 sm:px-6'

  return (
    <DialogPrimitive.Root open={open} modal={false}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          ref={attach}
          aria-modal={covering || undefined}
          tabIndex={-1}
          data-testid="side-panel"
          className="side-panel fixed inset-0 z-50 flex h-[100dvh] flex-col bg-surface bg-theme-card pb-[env(safe-area-inset-bottom)] text-ink focus:outline-none sm:left-auto sm:w-[520px] sm:border-l sm:border-theme-edge sm:shadow-[-18px_0_40px_rgba(20,33,28,0.18)]"
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            opener.current = document.activeElement as HTMLElement | null
            contentRef.current?.focus()
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            const found = selector.current ? Array.from(document.querySelectorAll<HTMLElement>(selector.current)).find((el) => el.getClientRects().length > 0) : null
            ;(found ?? (opener.current?.isConnected ? opener.current : null))?.focus()
          }}
          onInteractOutside={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => {
            e.preventDefault()
            // An open menu or address list inside the panel takes Escape first.
            const t = e.target as HTMLElement | null
            if (ignoreEscape || t?.hasAttribute?.('data-suggest-open') || contentRef.current?.querySelector('[aria-haspopup][aria-expanded="true"]')) return
            void requestClose()
          }}
        >
          <GuardContext.Provider value={guard}>
          <CloseContext.Provider value={() => void requestClose()}>
            {header}
            {tabs?.length ? (
              <Tabs key={recordKey} value={active} onValueChange={(v) => onTabChange?.(v)} className="flex min-h-0 flex-1 flex-col">
                <TabsList className="mt-3 shrink-0 border-theme-edge px-4 sm:px-6">
                  {tabs.map((t) => (
                    <TabsTrigger key={t.value} value={t.value}>{t.label}</TabsTrigger>
                  ))}
                </TabsList>
                {tabs.map((t) => (
                  <TabsContent key={t.value} value={t.value} className={`${body} data-[state=inactive]:hidden`}>
                    {t.content}
                  </TabsContent>
                ))}
              </Tabs>
            ) : (
              <div className={floatingClose ? body : `${body} mt-3 border-t border-theme-edge`}>{children}</div>
            )}
          </CloseContext.Provider>
          </GuardContext.Provider>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

/** A fact's box color, the same on every record: when and who does it blue, money in green, money still owed gold (rose once late), the person stone (gold while nobody has it). The address stays white. */
function factTint(label: string, empty?: boolean, soft = false): string {
  if (/\baddress\b/i.test(label)) return 'none'
  if (empty && /\b(owner|closer|crew|scheduled|date)\b/i.test(label)) return 'gold'
  if (/\b(crew|schedul\w*|date|appointment|visit|next)\b/i.test(label)) return 'blue'
  if (/\b(late|overdue)\b/i.test(label)) return 'rose'
  // Category colors on: money owed and contract totals have colors of their own.
  const meaning = soft ? meaningFor(label, true) : null
  if (meaning) return MEANING_TINT[meaning].soft
  if (/\b(balance|owed?|due)\b/i.test(label)) return 'gold'
  if (/\b(paid|collected)\b/i.test(label)) return 'sage'
  return 'stone'
}

/** The symbol before a fact's name (category colors on): its name's meaning, else what its color says. */
const COLOR_MEANING: Record<string, Meaning> = { blue: 'booked', gold: 'waiting', rose: 'late', sage: 'done' }
function factMeaning(label: string, tint: string): Meaning | null {
  if (tint === 'none') return null
  if (tint === 'rose') return 'late'
  const named = meaningFor(label, true)
  return (named && named !== 'other' ? named : null) ?? COLOR_MEANING[tint] ?? null
}

/**
 * One fact in a panel's Overview. `empty` = nothing there yet: dashed and quiet. `action` = the way to fill it: the whole tile is
 * the link. Pass `action` only to someone who may do it.
 */
export function PanelFact({ label, children, empty, action, onSelect, href, tint: forced }: { label: string; children?: React.ReactNode; empty?: boolean; /** Only when the label cannot say it (nothing is owed). */ tint?: string; action?: { href: string; label: string }; /** The tile is a button (opens the part of the page that holds this fact). */ onSelect?: () => void; /** The whole tile is a link to the page or section that holds this fact. */ href?: string }) {
  const box = 'look-plain panel-tile min-w-0 text-ink'
  const soft = useBoxColors()
  const tint = forced ?? factTint(label, empty, soft)
  const body = (
    <>
      <div className="text-ui-sm text-ink-muted"><Named meaning={soft ? factMeaning(label, tint) : null}>{label}</Named></div>
      {children ? <div className={`mt-1 break-words ${empty ? 'text-ink-muted' : 'font-medium'}`}>{children}</div> : null}
    </>
  )
  if (onSelect) return <button type="button" data-tint={tint} onClick={onSelect} className={`${box} flex min-h-tap flex-col items-start text-left hover:ring-1 hover:ring-accent`}>{body}</button>
  if (href) return <Link href={href} data-tint={tint} className={`${box} flex min-h-tap flex-col hover:ring-1 hover:ring-accent`}>{body}</Link>
  if (!action) return <div data-tint={tint} className={box}>{body}</div>
  return (
    <Link href={action.href} data-tint={tint} className={`${box} flex min-h-tap flex-col`}>
      {body}
      <span className="mt-1 inline-flex items-center gap-1 font-semibold [color:var(--theme-accent-ink,var(--theme-heading,#6a6119))]">
        {action.label}
        <ChevronRight aria-hidden="true" className="h-4 w-4" strokeWidth={1.75} />
      </span>
    </Link>
  )
}

/** A record's address, with the map one tap away (a phone opens its maps app, which gives directions). The saved pin wins over the words. */
export function AddressFact({ address, lat, lng }: { address: string | null | undefined; lat?: number | null; lng?: number | null }) {
  return (
    <PanelFact label="Address" empty={!address}>
      {address ? (
        <span className="flex items-center justify-between gap-3">
          <span className="min-w-0 break-words">{address}</span>
          <a href={propertyMapHref({ lat: lat ?? null, lng: lng ?? null, address_text: address })} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'secondary', size: 'sm', className: 'min-w-tap shrink-0' })}>Map</a>
        </span>
      ) : (
        'No address'
      )}
    </PanelFact>
  )
}

/** A titled white card in a panel (scope of work, payments, a list). */
export function PanelCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} data-tint="none" className="look-plain panel-card flex min-w-0 flex-col gap-2 text-ink">
      <h3 className="text-ui-lg font-semibold">{title}</h3>
      {children}
    </section>
  )
}

/**
 * A panel's buttons: a bar that stays at the bottom of the panel while its form is scrolled. Primary last. `cancel`: true closes the
 * panel (asking first when something is unsaved); a function runs instead.
 */
export function PanelActions({ children, cancel }: { children?: React.ReactNode; cancel?: boolean | (() => void) }) {
  const close = React.useContext(CloseContext)
  const onCancel = typeof cancel === 'function' ? cancel : cancel ? close : null
  return (
    <div className="panel-actions">
      {onCancel ? (
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      ) : null}
      {children}
    </div>
  )
}
