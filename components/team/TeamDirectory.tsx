'use client'

import Link from 'next/link'
import { useState } from 'react'

import { ContactButtons } from '@/components/team/ContactButtons'
import { Avatar, TEAM_TONE } from '@/components/team/TeamList'
import { TeamProfilePanel } from '@/components/team/TeamProfilePanel'
import { EmptyState } from '@/components/ui/empty-state'
import { FilterBar } from '@/components/ui/filter-bar'
import { useSidePanelUrl } from '@/components/ui/side-panel'
import { cn } from '@/lib/cn'
import { DIRECTORY_KINDS, KIND_LABELS, searchDirectory, type DirectoryEntry, type DirectoryKind } from '@/lib/directory'
import type { Directory } from '@/lib/directory-db'
import { formatPhoneDashed } from '@/lib/format'
import type { TeamStatus } from '@/lib/team-status'

/** Status and hours per staff card id (`staff:<user id>`), already cut to what the viewer may see (lib/team-presence.ts). */
export type CardStatus = Record<string, { status: TeamStatus; hours: string | null }>

function Card({ entry, live, active, onOpen }: { entry: DirectoryEntry; live: CardStatus[string] | undefined; active: boolean; onOpen: () => void }) {
  return (
    <li className={cn('flex flex-col gap-2 rounded-ui border bg-surface p-3', active ? 'border-[#2c2c2a]' : live?.status.alert ? 'border-red-300' : 'border-surface-line')}>
      <button type="button" onClick={onOpen} data-card={entry.id} aria-haspopup="dialog" className="flex min-h-tap w-full items-center gap-3 rounded-ui text-left">
        <Avatar name={entry.name} online={live?.status.online ?? false} size="md" />
        <span className="min-w-0 flex-1">
          <span className="block break-words text-ui-lg font-bold text-ink">{entry.name}</span>
          <span className="block break-words text-ui-sm text-ink-muted">{entry.detail}</span>
          {entry.phone ? <span className="block text-ui-base text-ink">{formatPhoneDashed(entry.phone)}</span> : null}
        </span>
        <span aria-hidden="true" className="text-ui-lg font-bold text-ink">›</span>
      </button>
      {live ? <p className={cn('text-ui-sm font-semibold', TEAM_TONE[live.status.tone])}>{live.status.text}</p> : null}
      {live?.hours != null ? <p className="flex justify-between text-ui-sm text-ink-muted"><span>This week</span><b className="text-ink">{live.hours}</b></p> : null}
      {entry.note ? <p className="text-ui-sm text-ink-muted">{entry.note}</p> : !entry.phone && !entry.email ? <p className="text-ui-sm text-ink-muted">No phone or email saved</p> : null}
      <div className="mt-auto">
        <ContactButtons name={entry.name} phone={entry.phone} email={entry.email} />
      </div>
    </li>
  )
}

export default function TeamDirectory({ directory, statuses }: { directory: Directory; statuses: CardStatus }) {
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<DirectoryKind | null>(null)
  const panel = useSidePanelUrl()
  const kinds = DIRECTORY_KINDS.filter((k) => directory.entries.some((e) => e.kind === k))
  const found = searchDirectory(directory.entries, query)
  const shown = kind ? found.filter((e) => e.kind === kind) : found
  const q = query.trim()

  return (
    <div className="flex flex-col gap-3">
      <FilterBar search={query} onSearch={setQuery} searchPlaceholder="Search name, company or number" />
      {kinds.length > 1 ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
          {([null, ...kinds] as Array<DirectoryKind | null>).map((k) => (
            <button
              key={k ?? 'all'}
              type="button"
              aria-pressed={kind === k}
              onClick={() => setKind(k)}
              className={cn('inline-flex min-h-tap items-center rounded-full border px-4 text-ui-base font-semibold', kind === k ? 'border-[#2c2c2a] bg-[#2c2c2a] text-white' : 'border-gray-300 bg-white text-[#2c2c2a]')}
            >
              {k ? KIND_LABELS[k] : 'All'}
            </button>
          ))}
        </div>
      ) : null}
      {directory.failed.length > 0 ? (
        <p role="alert" className="rounded-ui border border-amber-300 bg-amber-50 p-3 text-ui-sm font-semibold text-amber-900">
          Could not load {directory.failed.map((k) => KIND_LABELS[k]).join(', ')}. Reload to try again.
        </p>
      ) : null}
      {shown.length > 0 ? (
        <ul aria-label="People and companies" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((e) => (
            <Card key={e.id} entry={e} live={statuses[e.id]} active={panel.id === e.id} onOpen={() => panel.open(e.id)} />
          ))}
        </ul>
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
      <TeamProfilePanel id={panel.id} entry={directory.entries.find((e) => e.id === panel.id) ?? null} onClose={panel.close} guard={panel.guard} />
    </div>
  )
}
