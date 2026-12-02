import Link from 'next/link'

import { TAB_LABELS, type FileTab } from '@/lib/customer-file/access'
import type { SectionTab } from '@/lib/customer-file/sections'

/**
 * Anchor chips for the one-page file: each opens its section (if closed) and jumps to it. Notes jump to the timeline
 * (the desktop rail, or the Notes block on a phone).
 */
export default function FileTabs({ base, tabs, open, labels = TAB_LABELS }: { base: string; tabs: FileTab[]; open: SectionTab[]; labels?: Record<FileTab, string> }) {
  return (
    <nav aria-label="File sections" className="sticky top-0 z-10 border-b border-surface-line bg-surface">
      <div className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-2">
        {tabs.map((t) => {
          const href = t === 'notes' ? `${base}#sec-notes` : `${base}?open=${Array.from(new Set([...open, t])).join(',')}#sec-${t}`
          return (
            <Link key={t} href={href} className={`inline-flex min-h-tap shrink-0 items-center border-b-2 border-transparent px-4 text-ui-sm font-semibold text-ink ${t === 'notes' ? 'lg:hidden' : ''}`}>
              {labels[t]}
            </Link>
          )
        })}
      </div>
    </nav>
  )
}
