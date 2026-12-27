'use client'

import Link from 'next/link'
import * as React from 'react'

import { ChevronDown } from 'lucide-react'

import { Card } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { FilterBar } from '@/components/ui/filter-bar'
import { cn } from '@/lib/cn'
import { filterSettingsGroups, type SettingsGroup } from '@/lib/settings-registry'

export default function SettingsHub({ groups }: { groups: SettingsGroup[] }) {
  const [q, setQ] = React.useState('')
  /** Phones: the groups start closed, each with its count; a search opens what it finds. */
  const [open, setOpen] = React.useState<Record<string, boolean>>({})
  const shown = filterSettingsGroups(groups, q)
  const searching = q.trim() !== ''
  return (
    <div className="flex flex-col gap-3">
      <FilterBar search={q} onSearch={setQ} searchPlaceholder="Search settings" />
      {shown.length === 0 ? <EmptyState title="No settings match" body="Try a shorter word, like “pay” or “user”." /> : null}
      {/* Flowing columns (two, three on a wide screen): a short group never leaves a blank under it. */}
      <div className="gap-3 md:columns-2 min-[1400px]:columns-3 [&>*]:mb-3 [&>*]:break-inside-avoid">
        {shown.map((g) => {
          const isOpen = searching || !!open[g.id]
          return (
            <Card key={g.id} className="px-4 py-1 md:py-3">
              <h2 className="text-ui-base font-semibold text-ink">
                <button type="button" aria-expanded={isOpen} aria-controls={`settings-${g.id}`} onClick={() => setOpen((o) => ({ ...o, [g.id]: !o[g.id] }))} className="flex min-h-tap w-full items-center justify-between gap-2 text-left md:hidden">
                  <span>{g.title}</span>
                  <span className="flex items-center gap-2 font-normal tabular-nums">{g.items.length}<ChevronDown aria-hidden="true" className={cn('h-5 w-5', isOpen && 'rotate-180')} /></span>
                </button>
                <span className="hidden md:block">{g.title}</span>
              </h2>
              <ul id={`settings-${g.id}`} className={cn('divide-y divide-surface-line max-md:border-t max-md:border-surface-line md:block', !isOpen && 'hidden')}>
                {g.items.map((i) => (
                  <li key={i.href}>
                    <Link href={i.href} className="flex min-h-tap flex-col justify-center py-1.5 hover:bg-surface-subtle">
                      <span className="font-semibold text-ink">{i.title}</span>
                      <span className="text-ui-sm text-ink">{i.description}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )
        })}
      </div>
    </div>
  )
}
