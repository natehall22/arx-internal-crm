'use client'

import { Mail, Phone, UserRound } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'

import { dialHref } from '@/components/team/ContactButtons'
import { EntryAvatar } from '@/components/team/EntryAvatar'
import { TEAM_TONE } from '@/components/team/TeamList'
import { TeamProfilePanel } from '@/components/team/TeamProfilePanel'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/field'
import { PageHeader } from '@/components/ui/page-header'
import { useSidePanelUrl } from '@/components/ui/side-panel'
import { toast } from '@/components/ui/toast'
import { ACTION_COLORS } from '@/lib/action-colors'
import { cn } from '@/lib/cn'
import { DIRECTORY_KINDS, KIND_LABELS, directoryGroups, isWorkingNow, searchDirectory, type DirectoryEntry, type DirectoryKind } from '@/lib/directory'
import type { Directory } from '@/lib/directory-db'
import { formatPhoneDashed, mailtoHref } from '@/lib/format'
import type { TeamStatus } from '@/lib/team-status'

/** Status and hours per staff card id (`staff:<user id>`), already cut to what the viewer may see (lib/team-presence.ts). */
export type CardStatus = Record<string, { status: TeamStatus; hours: string | null }>

const ROUND = 'inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full'

/** Desk computers can't dial: the number is shown, and a click copies it. */
async function copyNumber(number: string) {
  try {
    await navigator.clipboard.writeText(number)
    toast.success('Copied')
  } catch {
    toast.error('Could not copy')
  }
}

/** One compact line per contact: the row opens the profile, the round button calls (email when there is no number). */
function Row({ entry, live, active, onOpen, onAsk }: { entry: DirectoryEntry; live: CardStatus[string] | undefined; active: boolean; onOpen: () => void; onAsk: (id: string) => void }) {
  const tel = dialHref(entry.phone)
  const mail = tel ? null : mailtoHref(entry.email)
  const working = isWorkingNow(live?.status)
  return (
    <li aria-current={active ? 'true' : undefined} className={cn('flex min-h-[72px] items-center gap-2 border-b border-l-4 border-b-surface-line pr-2', active ? 'border-l-brand-700 bg-amber-50' : 'border-l-transparent bg-surface')}>
      <button type="button" onClick={onOpen} data-card={entry.id} aria-haspopup="dialog" className="flex min-h-[72px] min-w-0 flex-1 items-center gap-3 py-1 pl-2 text-left">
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
      {entry.phone ? (
        <button type="button" onClick={() => copyNumber(formatPhoneDashed(entry.phone))} aria-label={`Copy ${entry.name}'s number`} className="hidden min-h-tap shrink-0 rounded-ui px-2 text-ui-base font-semibold text-ink hover:bg-surface-subtle lg:inline-flex lg:items-center">
          {formatPhoneDashed(entry.phone)}
        </button>
      ) : null}
      {tel ? (
        <a href={tel} aria-label={`Call ${entry.name}`} className={cn(ROUND, ACTION_COLORS.call)}>
          <Phone aria-hidden className="h-5 w-5" />
        </a>
      ) : mail ? (
        <a href={mail} aria-label={`Email ${entry.name}`} className={cn(ROUND, ACTION_COLORS.email)}>
          <Mail aria-hidden className="h-5 w-5" />
        </a>
      ) : entry.noteId ? (
        // The number is another rep's: this opens their card.
        <button type="button" onClick={() => onAsk(entry.noteId as string)} aria-label={entry.note ?? 'Ask for the number'} className={cn(ROUND, 'border border-gray-300 bg-white text-[#2c2c2a]')}>
          <UserRound aria-hidden className="h-5 w-5" />
        </button>
      ) : null}
    </li>
  )
}

export default function TeamDirectory({ directory, statuses }: { directory: Directory; statuses: CardStatus }) {
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<DirectoryKind | null>(null)
  const panel = useSidePanelUrl()
  const chips = useRef<HTMLDivElement>(null)
  const q = query.trim()
  const found = searchDirectory(directory.entries, query)
  // No empty chips; during a search only lists with a match show, plus the one selected.
  const kinds = DIRECTORY_KINDS.filter((k) => k === kind || found.some((e) => e.kind === k))
  const shown = kind ? found.filter((e) => e.kind === kind) : found
  // Counts follow the search, so no number on the screen is stale.
  const count = q ? shown.length : directory.entries.length
  const countLabel = q ? `${count} ${count === 1 ? 'match' : 'matches'}` : `${count} ${count === 1 ? 'contact' : 'contacts'}`
  const groups = directoryGroups(shown, { sections: !kind && !q, working: (e) => isWorkingNow(statuses[e.id]?.status) })

  useEffect(() => {
    chips.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' })
  }, [kind])

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
      <PageHeader title="Directory" className="pb-0" meta={<span className="text-gray-700">{countLabel}</span>} />
      <div role="search">
        <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name, company or number" aria-label="Search name, company or number" className="w-full placeholder:!text-gray-600 sm:max-w-md" />
      </div>
      {kinds.length > 0 && new Set(directory.entries.map((e) => e.kind)).size > 1 ? (
        <div className="relative">
          <div ref={chips} className="flex gap-2 overflow-x-auto py-1 pr-8 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label="Show">
            {([null, ...kinds] as Array<DirectoryKind | null>).map((k) => (
              <Button key={k ?? 'all'} variant={kind === k ? 'primary' : 'secondary'} aria-pressed={kind === k} onClick={() => setKind(k)} className="min-h-tap shrink-0 rounded-full px-4 text-ui-base">
                {k ? KIND_LABELS[k] : 'All'} {k ? found.filter((e) => e.kind === k).length : found.length}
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
                  <Row key={e.id} entry={e} live={statuses[e.id]} active={panel.id === e.id} onOpen={() => panel.open(e.id)} onAsk={panel.open} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : directory.entries.length === 0 ? (
        <EmptyState title="No one here yet" body="People, crews and suppliers appear here as they are added to the company." />
      ) : (
        <EmptyState title="No match" className="[&_p+p]:text-gray-700" body={q ? `Nothing for “${q}”${kind ? ` in ${KIND_LABELS[kind]}` : ''}.` : 'Nothing in this list.'} />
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
