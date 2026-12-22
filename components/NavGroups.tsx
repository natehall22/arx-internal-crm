'use client'

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'

import { collapsibleGroupIds, readMenuOpen, writeMenuOpen, type MenuOpen } from '@/lib/menu-collapse'
import { viewerId } from '@/lib/theme-mode'
import type { MenuGroup, MenuGroupId, MenuItem } from '@/lib/nav-config'

/** Before paint in the browser; a plain effect on the server, where a layout effect only warns. */
const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

/**
 * Which sections are open. One per <Nav />, shared by the sidebar and the More sheet. The current page's section opens once per
 * page visited; after that the person's own taps stand. Height animates only after a tap, so a page load never moves the menu.
 */
export function useMenuOpen(pathname: string | null, activeGroup: MenuGroupId | null) {
  const [open, setOpen] = useState<MenuOpen>({})
  const [animate, setAnimate] = useState(false)
  const openedFor = useRef<string | null>(null)

  useIsoLayoutEffect(() => {
    // Merged, not replaced: a section already opened for this page must survive a re-run of this effect.
    setOpen((o) => ({ ...readMenuOpen(viewerId()), ...o }))
  }, [])

  const change = useCallback((id: MenuGroupId, value: boolean) => {
    setOpen((o) => {
      if (o[id] === value) return o
      const next = { ...o, [id]: value }
      writeMenuOpen(viewerId(), next)
      return next
    })
  }, [])

  useIsoLayoutEffect(() => {
    // The group is unknown until permissions arrive; wait for it.
    if (!activeGroup || openedFor.current === pathname) return
    openedFor.current = pathname
    change(activeGroup, true)
  }, [pathname, activeGroup, change])

  const toggle = useCallback((id: MenuGroupId) => {
    setAnimate(true)
    change(id, !open[id])
  }, [change, open])

  return { open, animate, toggle }
}

/** The named groups of the menu. The sidebar and the phone More sheet differ only in their classes and rows. */
export default function NavGroups({ groups, currentHref, menu, classes, renderItem }: {
  groups: readonly MenuGroup[]
  /** The lit menu row: a closed section holding it is marked, so people still see where they are. */
  currentHref: string | null
  menu: ReturnType<typeof useMenuOpen>
  classes: { group: string; header: string }
  renderItem: (item: MenuItem) => ReactNode
}) {
  const uid = useId()
  const collapsible = collapsibleGroupIds(groups)
  const slide = menu.animate ? 'duration-150 motion-reduce:transition-none' : ''
  return (
    <>
      {groups.map((g) => {
        const can = collapsible.has(g.id)
        const open = !can || menu.open[g.id] === true
        const listId = `${uid}-${g.id}`
        const rows = g.items.map(renderItem)
        const here = !open && g.items.some((i) => i.href === currentHref)
        return (
          <div key={g.id} role="group" aria-label={g.label ?? 'Start'} className={classes.group}>
            {g.label && !can && <div aria-hidden className={`${classes.header} pb-1 pt-3`}>{g.label}</div>}
            {g.label && can && (
              <button type="button" aria-expanded={open} aria-controls={listId} onClick={() => menu.toggle(g.id)} className={`${classes.header} ${here ? 'font-extrabold' : ''} flex min-h-[44px] w-full items-center justify-between gap-2 text-left`}>
                <span className="flex items-center gap-2">
                  {open ? g.label : `${g.label} · ${g.items.length}`}
                  {here && (
                    <>
                      <span data-here aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-[var(--theme-nav-bar,#d97706)]" />
                      <span className="sr-only">, has the current page</span>
                    </>
                  )}
                </span>
                <ChevronDown className={`h-4 w-4 shrink-0 ${slide && `transition-transform ${slide}`} ${open ? 'rotate-180' : ''}`} aria-hidden />
              </button>
            )}
            {can ? (
              // Grid rows 0fr -> 1fr animates to the natural height; invisible takes closed rows out of the tab order.
              <div id={listId} className={`grid shrink-0 ${slide && `transition-[grid-template-rows,visibility] ${slide}`} ${open ? 'visible grid-rows-[1fr]' : 'invisible grid-rows-[0fr]'}`}>
                <div className={`${classes.group} min-h-0 overflow-hidden [&_a:focus-visible]:-outline-offset-2`}>{rows}</div>
              </div>
            ) : rows}
          </div>
        )
      })}
    </>
  )
}
