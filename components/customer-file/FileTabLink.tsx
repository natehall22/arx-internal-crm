'use client'

import Link from 'next/link'

import { useActiveSection } from '@/lib/customer-file/active-section'
import type { SectionTab } from '@/lib/customer-file/sections'

/** A section tab that says where you are: the section near the top of the screen, else the first open one. */
export default function FileTabLink({ tab, first, href, className, children }: { tab: SectionTab; first: boolean; href: string; className: string; children: React.ReactNode }) {
  const active = useActiveSection()
  return (
    <Link href={href} className={className} aria-current={(active ? active === tab : first) ? 'true' : undefined}>
      {children}
    </Link>
  )
}
