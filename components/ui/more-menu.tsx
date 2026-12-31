'use client'

import * as React from 'react'

import { buttonVariants } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { cn } from '@/lib/cn'

export type MoreMenuItem = { key: string; label: string; href?: string; /** With href: open in a new tab. */ newTab?: boolean; onSelect?: () => void; disabled?: boolean; /** Listed only on a phone (the wider screen shows it as a button). */ phoneOnly?: boolean }

const PANEL_WIDTH = 224 // px, min-w-[14rem]
const rowCls = 'flex min-h-[44px] w-full items-center px-3 text-left text-base font-medium text-ink hover:bg-inset disabled:text-ink disabled:bg-gray-200 disabled:cursor-not-allowed disabled:hover:bg-gray-200'

/** True on a phone-width screen. Server render and first paint say false (the dropdown); the effect corrects it. */
export function usePhone(): boolean {
  return usePhoneKnown() === true
}

/** The same answer, saying null until the browser has given one (for a screen that must not draw one layout then swap). */
export function usePhoneKnown(): boolean | null {
  const [phone, setPhone] = React.useState<boolean | null>(null)
  React.useEffect(() => {
    const q = window.matchMedia('(max-width: 639px)')
    const sync = () => setPhone(q.matches)
    sync()
    q.addEventListener('change', sync)
    return () => q.removeEventListener('change', sync)
  }, [])
  return phone
}

/**
 * The one "More" menu for less-used actions. Desktop: a dropdown that opens toward whichever side keeps it on screen.
 * Phone: the same bottom sheet as the app's own More (Dialog). Plain disclosure semantics (a button that shows a list of
 * buttons/links), no menu roles. Items are data, not children, so a dialog an item opens lives OUTSIDE the menu and keeps its
 * state when the menu closes: keep that dialog in the caller and open it from `onSelect`.
 */
export function MoreMenu({ items, label = 'More', primary = false, phoneIcon, icon, short }: { items: MoreMenuItem[]; label?: string; /** Shown instead of the label under 1400px (the label stays the button's name). */ short?: string; /** On a phone the button is this icon (the label stays its name). */ phoneIcon?: React.ReactNode; /** A small bare icon button at every size (a card's own menu). */ icon?: React.ReactNode; /** The screen's main action (filled button). */ primary?: boolean }) {
  const phone = usePhone()
  const [open, setOpen] = React.useState(false)
  const [alignRight, setAlignRight] = React.useState(false)
  const [at, setAt] = React.useState<React.CSSProperties | null>(null)
  const box = React.useRef<HTMLDivElement>(null)
  const trigger = React.useRef<HTMLButtonElement>(null)
  const id = React.useId()

  React.useEffect(() => {
    if (!open || phone) return
    const away = (e: PointerEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); trigger.current?.focus() } }
    document.addEventListener('pointerdown', away)
    // Tabbing out of the menu closes it (focus moving to anything outside the button + list).
    const leave = (e: FocusEvent) => { if (box.current && e.target instanceof Node && !box.current.contains(e.target)) setOpen(false) }
    document.addEventListener('keydown', esc)
    document.addEventListener('focusin', leave)
    // A fixed list does not move with its button, so scrolling closes it.
    const scrolled = () => { if (icon) setOpen(false) }
    window.addEventListener('scroll', scrolled, true)
    return () => { window.removeEventListener('scroll', scrolled, true); document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); document.removeEventListener('focusin', leave) }
  }, [open, phone, icon])

  const listed = items.filter((it) => !it.phoneOnly || phone)
  if (items.length === 0) return null

  const pick = (it: MoreMenuItem) => {
    setOpen(false)
    // After the menu (or sheet) has closed, so a dialog the action opens is not fighting the sheet for focus.
    if (it.onSelect) window.setTimeout(it.onSelect, 0)
  }
  const list = listed.map((it) =>
    it.href ? (
      <a key={it.key} href={it.href} {...(it.newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})} className={rowCls} onClick={() => setOpen(false)}>{it.label}</a>
    ) : (
      <button key={it.key} type="button" disabled={it.disabled} className={rowCls} onClick={() => pick(it)}>{it.label}</button>
    )
  )

  return (
    <div ref={box} className="relative">
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls={phone ? undefined : id}
        onClick={() => {
          // Which side keeps the panel on screen is decided here, before it renders (no first-frame jump).
          const r = trigger.current?.getBoundingClientRect()
          if (r) setAlignRight(r.left + PANEL_WIDTH > window.innerWidth - 8)
          // An icon menu sits in rows that scroll sideways (tables): pin the list to the screen, above the button near the bottom.
          if (r && icon) {
            const up = r.bottom + items.length * 44 + 16 > window.innerHeight
            setAt({ position: 'fixed', top: up ? undefined : r.bottom, bottom: up ? window.innerHeight - r.top : undefined, right: Math.max(8, window.innerWidth - r.right) })
          }
          setOpen((o) => !o)
        }}
        className={icon ? 'inline-flex min-h-tap min-w-tap items-center justify-center rounded-ui text-ink hover:bg-inset focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent' : cn(buttonVariants({ variant: primary ? 'primary' : 'secondary' }), phoneIcon && 'max-sm:min-w-tap max-sm:px-0')}
      >
        {icon ? <><span aria-hidden="true">{icon}</span><span className="sr-only">{label}</span></> : phoneIcon ? <><span aria-hidden="true" className="sm:hidden">{phoneIcon}</span><span className="max-sm:sr-only">{label}</span></> : short ? <><span aria-hidden="true" className="min-[1400px]:hidden">{short}</span><span className="max-[1399px]:sr-only">{label}</span></> : label}
      </button>
      {phone ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent title={label}>
            <div className="flex flex-col divide-y divide-surface-line">{list}</div>
          </DialogContent>
        </Dialog>
      ) : open ? (
        <div id={id} style={icon ? at ?? undefined : undefined} className={`${icon ? 'fixed' : 'absolute'} z-30 mt-1 min-w-[14rem] rounded-box border border-surface-line bg-surface py-1 shadow-lg ${icon ? '' : alignRight ? 'right-0' : 'left-0'}`}>{list}</div>
      ) : null}
    </div>
  )
}
