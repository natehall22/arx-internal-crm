'use client'

import { useEffect } from 'react'

import { setActiveSection } from '@/lib/customer-file/active-section'
import type { SectionTab } from '@/lib/customer-file/sections'

/** Tells the Notes composer which section is near the top of the screen (see lib/customer-file/active-section.ts). Forgotten on leaving the page. */
export default function ActiveSectionWatcher() {
  useEffect(() => {
    const els = Array.from(document.querySelectorAll<HTMLElement>('section[id^="sec-"]'))
    const obs = new IntersectionObserver(
      (entries) => {
        const hit = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0]
        if (hit) setActiveSection(hit.target.id.slice(4) as SectionTab)
      },
      { rootMargin: '-10% 0px -70% 0px' }
    )
    els.forEach((el) => obs.observe(el))
    return () => {
      obs.disconnect()
      setActiveSection(null)
    }
  }, [])
  return null
}
