'use client'

import { Mail, Phone } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'

import { dialHref } from '@/components/team/ContactButtons'
import { EntryAvatar } from '@/components/team/EntryAvatar'
import { TEAM_TONE } from '@/components/team/TeamList'
import { TeamProfilePanel } from '@/components/team/TeamProfilePanel'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/field'
import { useSidePanelUrl } from '@/components/ui/side-panel'
import { ACTION_COLORS } from '@/lib/action-colors'
import { cn } from '@/lib/cn'
import { DIRECTORY_KINDS, KIND_LABELS, directoryGroups, isWorkingNow, searchDirectory, type DirectoryEntry, type DirectoryKind } from '@/lib/directory'
import type { Directory } from '@/lib/directory-db'
import { mailtoHref } from '@/lib/format'
import type { TeamStatus } from '@/lib/team-status'

/** Status and hours per staff card id (`staff:<user id>`), already cut to what the viewer may see (lib/team-presence.ts). */
export type CardStatus = Record<string, { status: TeamStatus; hours: string | null }>

const ROUND = 'inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full'

/** One compact line per contact: the row opens the profile, the round button calls (email when there is no number). */
function Row({ entry, live, active, onOpen }: { entry: DirectoryEntry; live: CardStatus[string] | undefined; active: boolean; onOpen: () => void }) {
  const tel = dialHref(entry.phone)
  const mail = tel ? null : mailtoHref(entry.email)
  const working = isWorkingNow(live?.status)
  return (
    <li className={cn('flex min-h-[72px] items-center gap-2 border-b border-surface-line pr-2', active ? 'bg-surface-subtle' : 'bg-surface')}>
      <button type="button" onClick={onOpen} data-card={entry.id} aria-haspopup="dialog" className="flex min-h-[72px] min-w-0 flex-1 items-center gap-3 py-1 pl-3 text-left">
        <EntryAvatar entry={entry} online={live?.status.online ?? false} size="md" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-ui-lg font-semibold leading-6 text-ink">{entry.name}</span>
          <span className="block truncate text-ui-sm leading-5 text-gray-700">{entry.detail}</span>
          {working && live ? (
            <span className={cn('block truncate text-ui-sm font-semibold leading-5', TEAM_TONE[live.status.tone])}>{live.status.text}</span>
          ) : entry.note ? (
            <span className="block truncate text-ui-sm leading-5 text-gray-700">{entry.note}</span>
          ) : null}
        </span>
      </button>
      {tel ? (
        <a href={tel} aria-label={`Call ${entry.name}`} className={cn(ROUND, ACTION_COLORS.call)}>
          <Phone aria-hidden className="h-5 w-5" />
        </a>
      ) : mail ? (
        <a href={mail} aria-label={`Email ${entry.name}`} className={cn(ROUND, ACTION_COLORS.email)}>
          <Mail aria-hidden className="h-5 w-5" />
        </a>
      ) : null}
    </li>
  )
}

export default function TeamDirectory({ directory, statuses }: { directory: Directory; statuses: CardStatus }) {
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<DirectoryKind | null>(null)
  const panel = useSidePanelUrl()
  const chips = useRef<HTMLDivElement>(null)
  const counts = new Map(DIRECTORY_KINDS.map((k) => [k, directory.entries.filter((e) => e.kind === k).length]))
  const kinds = DIRECTORY_KINDS.filter((k) => counts.get(k))
  const q = query.trim()
  const found = searchDirectory(directory.entries, query)
  const shown = kind ? found.filter((e) => e.kind === kind) : found
  const groups = directoryGroups(shown, { sections: !kind && !q, working: (e) => isWorkingNow(statuses[e.id]?.status) })

  useEffect(() => {
    chips.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' })
  }, [kind])

  return (
    <div className="flex flex-col gap-2">
      <div role="search">
        <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name, company or number" aria-label="Search name, company or number" className="w-full placeholder:text-gray-600 sm:max-w-md" />
      </div>
      {kinds.length > 1 ? (
        <div className="relative">
          <div ref={chips} className="flex gap-2 overflow-x-auto py-1 pr-8 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label="Show">
            {([null, ...kinds] as Array<DirectoryKind | null>).map((k) => (
              <Button key={k ?? 'all'} variant={kind === k ? 'primary' : 'secondary'} aria-pressed={kind === k} onClick={() => setKind(k)} className="min-h-tap shrink-0 rounded-full px-4 text-ui-base">
                {k ? KIND_LABELS[k] : 'All'} {k ? counts.get(k) : directory.entries.length}
              </Button>
            ))}
          </div>
          <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-surface-subtle to-transparent" />
        </div>
      ) : null}
      {directory.failed.length > 0 ? (
        <p role="alert" className="rounded-ui border border-amber-300 bg-amber-50 p-3 text-ui-sm font-semibold text-amber-900">
          Could not load {directory.failed.map((k) => KIND_LABELS[k]).join(', ')}. Reload to try again.
        </p>
      ) : null}
      {shown.length > 0 ? (
        <div aria-label="People and companies" role="region" className="rounded-ui border border-surface-line bg-surface">
          {groups.map((g) => (
            <section key={g.title ?? 'list'} aria-label={g.title ?? undefined}>
              {g.title ? <h2 className="sticky top-0 z-10 border-b border-surface-line bg-surface-subtle px-3 py-1 text-ui-sm font-bold text-ink">{g.title}</h2> : null}
              <ul>
                {g.rows.map((e) => (
                  <Row key={e.id} entry={e} live={statuses[e.id]} active={panel.id === e.id} onOpen={() => panel.open(e.id)} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : directory.entries.length === 0 ? (
        <EmptyState title="No one here yet" body="People, crews and suppliers appear here as they are added to the company." />
      ) : (
        <EmptyState title="No match" body={q ? `Nothing for “${q}”${kind ? ` in ${KIND_LABELS[kind]}` : ''}.` : 'Nothing in this list.'} />
      )}
      {directory.customersLink && q.length >= 2 ? (
        <Link href={`/customers?q=${encodeURIComponent(q)}`} className="inline-flex min-h-[48px] items-center justify-center rounded-ui border border-gray-300 bg-white px-4 text-base font-semibold text-[#2c2c2a]">
          Search customers for “{q}”
        </Link>
      ) : null}
      <TeamProfilePanel id={panel.id} entry={directory.entries.find((e) => e.id === panel.id) ?? null} onClose={panel.close} onOpen={panel.open} guard={panel.guard} />
    </div>
  )
}
