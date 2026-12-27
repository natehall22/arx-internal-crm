'use client'

import { useState } from 'react'
import { ChevronDown, Mail, Search } from 'lucide-react'

import { Input } from '@/components/ui/field'
import { cn } from '@/lib/cn'

export type ReportListItem = { id: string; title: string; blurb?: string; emailed?: boolean }
export type ReportListGroup = { name: string; items: ReportListItem[] }

const PAGE_ORDER = ['Saved', 'Money', 'Sales', 'Pipeline', 'Field', 'Jobs', 'Payroll']

/**
 * The ONE list of reports: searchable and grouped. `rows` = a slim column (side of an open report, or the phone sheet);
 * `page` = the whole screen when no report is picked, with what each one answers under its name. `folding` (phones) closes
 * the groups after the first, so every group is in sight at once; a search opens whatever matches.
 */
export function ReportList({ groups, current, onPick, layout = 'rows', folding = false }: {
  groups: ReportListGroup[]
  current: string | null
  onPick: (id: string) => void
  layout?: 'rows' | 'page'
  folding?: boolean
}) {
  const [query, setQuery] = useState('')
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  const q = query.trim().toLowerCase()
  // The full-screen list is laid out in columns, filled top to bottom: this order keeps the three about level.
  const ordered = layout === 'page' && !folding ? [...groups].sort((a, b) => PAGE_ORDER.indexOf(a.name) - PAGE_ORDER.indexOf(b.name)) : groups
  const shown = ordered
    .map((g) => ({ ...g, items: q ? g.items.filter((t) => `${t.title} ${g.name}`.toLowerCase().includes(q)) : g.items }))
    .filter((g) => g.items.length > 0)
  const home = groups.find((g) => g.items.some((t) => t.id === current))?.name
  const page = layout === 'page'
  return (
    <nav aria-label="Reports" className="flex min-w-0 flex-col gap-3">
      <div className={cn(page && 'sm:max-w-sm')}>
        <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} onClear={() => setQuery('')} placeholder="Find a report" aria-label="Find a report" icon={<Search className="h-[18px] w-[18px]" strokeWidth={1.75} />} />
      </div>
      {shown.length === 0 ? <p className="m-0 text-ui-base text-ink">No report is named “{query.trim()}”.</p> : null}
      <div className={cn(page ? 'gap-4 sm:columns-2 xl:columns-3' : 'flex flex-col gap-3', folding && 'flex flex-col gap-2')}>
        {shown.map((g, at) => {
          const open = !folding || !!q || (opened[g.name] ?? (home ? g.name === home : at === 0 || (at === 1 && shown[0].name === 'Saved')))
          return (
            <section key={g.name} className={cn(page && 'look-card mb-4 break-inside-avoid rounded-card border border-surface-line bg-surface p-2 shadow-card', folding && 'mb-0')}>
              {folding && !q ? (
                <button type="button" aria-expanded={open} onClick={() => setOpened((o) => ({ ...o, [g.name]: !open }))} className="flex min-h-[44px] w-full items-center justify-between border-0 bg-transparent px-2 text-left text-ui-base font-semibold text-ink">
                  <span>{g.name} <span className="font-normal text-ink-muted">{g.items.length}</span></span>
                  <ChevronDown aria-hidden="true" className={cn('h-5 w-5 transition-transform', open && 'rotate-180')} />
                </button>
              ) : (
                <h2 className="m-0 px-2 pb-1 pt-1 text-ui-sm font-semibold uppercase tracking-wide text-ink-muted">{g.name}</h2>
              )}
              {open ? (
                <ul className="m-0 flex list-none flex-col p-0">
                  {g.items.map((t) => {
                    const on = t.id === current
                    return (
                      <li key={t.id}>
                        <button type="button" onClick={() => onPick(t.id)} aria-current={on ? 'page' : undefined} title={t.blurb}
                          className={cn('flex min-h-[44px] w-full items-center gap-2 rounded-ui border-0 border-l-[3px] border-solid px-2 py-1.5 text-left text-ui-sm text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent', on ? 'border-accent bg-accent-soft font-semibold' : 'border-transparent bg-transparent font-medium hover:bg-inset')}>
                          <span className="min-w-0 flex-1">
                            <span className="block break-words">{t.title}</span>
                            {page && !folding && t.blurb ? <span className="line-clamp-1 text-ui-sm font-normal text-ink-muted">{t.blurb}</span> : null}
                          </span>
                          {t.emailed ? <><Mail aria-hidden="true" className="h-4 w-4 shrink-0" /><span className="sr-only">, emailed on a schedule</span></> : null}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              ) : null}
            </section>
          )
        })}
      </div>
    </nav>
  )
}
