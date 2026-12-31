'use client'

import { useEffect } from 'react'

import { lookStyle } from '@/lib/company-look'

/** A company look on <html> (as the root layout does for a signed-in company), so dialogs in portals get it too. Default: the Charcoal & Gold preset. */
export default function HarnessLook({ preset = 'arx_charcoal' }: { preset?: 'arx_charcoal' | 'precision' | 'pearl_sage' }) {
  useEffect(() => {
    const el = document.documentElement
    const vars = lookStyle({ preset })
    for (const [k, v] of Object.entries(vars)) el.style.setProperty(k, v)
    el.dataset.look = 'themed'
    // The root layout's rule (app/layout.tsx): a look with a light menu gets the soft shape.
    if (vars['--theme-nav-surface' as keyof typeof vars] === 'light') el.dataset.lookShape = 'soft'
    return () => {
      delete el.dataset.lookShape
      for (const k of Object.keys(vars)) el.style.removeProperty(k)
      delete el.dataset.look
      delete el.dataset.lookShape
    }
  }, [preset])
  return null
}
