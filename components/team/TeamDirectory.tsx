'use client'

import { ChevronRight, Mail, Phone, UserRound } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'

import { dialHref } from '@/components/team/ContactButtons'
import { EntryAvatar } from '@/components/team/EntryAvatar'
import { TEAM_TONE } from '@/components/team/TeamList'
import { TeamProfilePanel } from '@/components/team/TeamProfilePanel'
import { Card } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/field'
import { ListCard, ListRow } from '@/components/ui/list'
import { PageHeader } from '@/components/ui/page-header'
import { Segmented } from '@/components/ui/segmented'
import { useSidePanelUrl } from '@/components/ui/side-panel'
import { toast } from '@/components/ui/toast'
import { usePollBeat } from '@/hooks/useRealtimeUpdates'
import { ACTION_COLORS } from '@/lib/action-colors'
import { cn } from '@/lib/cn'
import { DIRECTORY_KINDS, KIND_LABELS, phoneLabel, searchDirectory, type DirectoryEntry } from '@/lib/directory'
import type { Directory } from '@/lib/directory-db'
import { formatPhone, mailtoHref } from '@/lib/format'
import type { TeamBoard } from '@/lib/team-board'
import { sortTeam, type TeamStatus } from '@/lib/team-status'

const ROUND = 'relative z-10 inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full'
/** Call and Email say what they do. */
const REACH = 'relative z-10 inline-flex h-12 shrink-0 items-center justify-center gap-2 rounded-full px-4 text-ui-base font-semibold'

/** Desk computers can't dial: the number is shown, and a click copies it. */
async function copyNumber(number: string) {
  try {
    await navigator.clipboard.writeText(number)
    toast.success('Copied')
  } catch {
    toast.error('Could not copy')
  }
}

/** Plain text on a phone (the Call button dials); a click-to-copy button from a computer up. */
function PhoneText({ name, phone }: { name: string; phone: string }) {
  return (
    <>
      <span className="break-words text-ui-base font-medium tabular-nums text-ink lg:hidden">{phoneLabel(phone)}</span>
      <button type="button" onClick={() => copyNumber(formatPhone(phone))} aria-label={`Copy ${name}'s number`} className="relative z-10 hidden min-h-tap items-center rounded-ui text-left text-ui-base font-medium tabular-nums text-ink hover:underline lg:inline-flex">
        {phoneLabel(phone)}
      </button>
    </>
  )
}

/** Call, or email when there is no number to dial, or "ask who holds it". */
function Reach({ entry, onAsk }: { entry: DirectoryEntry; onAsk: (id: string) => void }) {
  const tel = dialHref(entry.phone)
  const mail = tel ? null : mailtoHref(entry.email)
  if (tel) {
    return (
      <a href={tel} aria-label={`Call ${entry.name}`} className={cn(REACH, ACTION_COLORS.call)}>
        <Phone aria-hidden className="h-5 w-5" />
        Call
      </a>
    )
  }
  if (mail) {
    return (
      <a href={mail} aria-label={`Email ${entry.name}`} className={cn(REACH, ACTION_COLORS.email)}>
        <Mail aria-hidden className="h-5 w-5" />
        Email
      </a>
    )
  }
  if (!entry.noteId) return null
  // The number is another rep's: this opens their card.
  return (
    <button type="button" onClick={() => onAsk(entry.noteId as string)} aria-label={entry.note ?? 'Ask for the number'} className={cn(ROUND, 'border border-surface-line bg-surface text-ink')}>
      <UserRound aria-hidden className="h-5 w-5" />
    </button>
  )
}

/** A time never breaks across two lines ("since 7:00" / "AM"). Non-breaking spaces read and search as spaces. */
const keepTimes = (text: string) => text.replace(/ (?=[AP]M\b)/g, '\u00a0').replace(/since (?=\d)/g, 'since\u00a0')

/**
 * One staff member. The whole card opens the profile (a button laid under the content); call and copy sit above it.
 * `live` arrives already cut to what the viewer may see; without it the card is name, role and phone.
 */
function StaffCard({ entry, live, next, crew, idle, active, onOpen, onAsk }: { entry: DirectoryEntry; live: TeamBoard['statuses'][string] | undefined; next: string | undefined; crew: 'job' | 'visit' | undefined; idle: boolean; active: boolean; onOpen: () => void; onAsk: (id: string) => void }) {
  const role = Array.from(new Set([entry.detail, entry.team].filter(Boolean))).join(' · ')
  return (
    <li aria-current={active ? 'true' : undefined} className="min-w-0">
      <Card className={cn('relative flex h-full flex-col p-4 transition-colors hover:bg-inset sm:p-5', active && '!bg-accent-soft outline outline-2 outline-accent')}>
        <button type="button" onClick={onOpen} data-card={entry.id} aria-haspopup="dialog" aria-label={[`${entry.name} ${role}`, live?.status.text].filter(Boolean).join(', ')} className="absolute inset-0 rounded-card" />
        <div className="flex items-start gap-3">
          <EntryAvatar entry={entry} online={false} size="md" />
          <div className="min-w-0 flex-1">
            <p className="break-words text-ui-lg font-semibold text-ink">{entry.name}</p>
            <p className="break-words text-ui-sm text-ink-muted">{role}</p>
          </div>
          <ChevronRight aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-ink-muted" strokeWidth={1.75} />
        </div>
        {live ? (
          <p data-status className={cn('mt-3 flex items-start gap-2 text-ui-base font-semibold', TEAM_TONE[live.status.tone])}>
            <span aria-hidden="true" className="mt-2 h-2 w-2 shrink-0 rounded-full bg-current" />
            <span className="min-w-0 break-words">{keepTimes(live.status.text)}</span>
          </p>
        ) : null}
        {next ? <p className={cn('line-clamp-2 break-words text-ui-sm text-ink', live ? 'mt-1 pl-4' : 'mt-3')}>{crew ? `Crew’s next ${crew}` : 'Next'}: {keepTimes(next)}</p> : idle && !(live && isWorking(live.status)) ? <p className={cn('text-ui-sm text-ink', live ? 'mt-1 pl-4' : 'mt-3')}>Nothing scheduled today</p> : null}
        <div className="mt-auto pt-3">
          <div className="flex min-h-[60px] items-center justify-between gap-3 border-t border-surface-line pt-3">
            <div className="flex min-w-0 flex-col items-start">
              {entry.phone ? <PhoneText name={entry.name} phone={entry.phone} /> : <span className="flex min-h-11 items-center text-ui-base text-ink-muted">No phone yet</span>}
              {live?.hours && live.hours !== '—' ? <span className="text-ui-sm text-ink-muted">{live.hours} this week</span> : null}
            </div>
            <Reach entry={entry} onAsk={onAsk} />
          </div>
        </div>
      </Card>
    </li>
  )
}

/** The three counts over the cards. "Working" = working right now (clocked in, on break, at an appointment, knocking). */
const isWorking = (s: TeamStatus) => ['on_job', 'on_break', 'appointment', 'knocking'].includes(s.tier)
const BUCKETS: ReadonlyArray<{ label: string; dot: string; has: (s: TeamStatus) => boolean }> = [
  { label: 'Working', dot: 'text-green-800', has: isWorking },
  { label: 'Active in the last hour', dot: 'text-blue-800', has: (s) => s.tier === 'online' || s.tier === 'active' },
  { label: 'No recent activity', dot: 'text-ink-muted', has: (s) => s.tier === 'offline' },
]

function Counts({ people }: { people: TeamStatus[] }) {
  return (
    <Card>
      <dl aria-label="Right now" className="grid grid-cols-[auto_minmax(0,1fr)_auto] divide-x divide-surface-line sm:grid-cols-3">
        {BUCKETS.map((b) => (
          <div key={b.label} className="flex min-w-0 flex-col-reverse justify-end px-3 py-2 sm:px-5 sm:py-3">
            <dt className="flex items-start gap-1.5 text-ui-sm text-ink">
              <span aria-hidden="true" className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full bg-current', b.dot)} />
              <span>{b.label}</span>
            </dt>
            <dd className="text-ui-xl font-semibold tabular-nums text-ink">{people.filter(b.has).length}</dd>
          </div>
        ))}
      </dl>
    </Card>
  )
}

/** One company contact: the row opens the profile, the round button calls. */
function ContactRow({ entry, active, onOpen, onAsk }: { entry: DirectoryEntry; active: boolean; onOpen: () => void; onAsk: (id: string) => void }) {
  return (
    <ListRow
      aria-current={active ? 'true' : undefined}
      className={cn('relative !items-center', active && 'bg-accent-soft')}
      leading={<EntryAvatar entry={entry} online={false} size="md" />}
      // Everything sits in the title column: the call button is taller than a name, so anything under the name's own row would hang below a gap.
      title={
        <>
          <button type="button" onClick={onOpen} data-card={entry.id} aria-haspopup="dialog" className="-my-2.5 block py-2.5 text-left after:absolute after:inset-0">
            {entry.name}
          </button>
          {[entry.detail, entry.note].map((line) => (line ? <span key={line} className="block text-ui-sm font-normal text-ink-muted">{line}</span> : null))}
        </>
      }
      value={
        <span className="flex items-center gap-3">
          {entry.phone ? <span className="hidden sm:inline"><PhoneText name={entry.name} phone={entry.phone} /></span> : null}
          <Reach entry={entry} onAsk={onAsk} />
        </span>
      }
    />
  )
}

type Tab = 'staff' | 'contacts'
const OFF: TeamStatus = { tier: 'offline', text: 'Offline', tone: 'muted', online: false, alert: false }

/** The server's lines, re-read on the shared once-a-minute poll. A failed read keeps what is on screen. */
function useLiveBoard(initial: TeamBoard): TeamBoard {
  const [board, setBoard] = useState(initial)
  const beat = usePollBeat()
  const first = useRef<number | undefined>(undefined)
  useEffect(() => setBoard(initial), [initial])
  useEffect(() => {
    if (beat === undefined) return
    // The first beat arrives with the page: it already has that answer.
    if (first.current === undefined) {
      first.current = beat
      return
    }
    let gone = false
    fetch('/api/team/status', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((b: TeamBoard | null) => {
        if (!gone && b?.statuses) setBoard(b)
      })
      .catch(() => {})
    return () => {
      gone = true
    }
  }, [beat])
  return board
}

export default function TeamDirectory({ directory, board }: { directory: Directory; board: TeamBoard }) {
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<Tab>('staff')
  const panel = useSidePanelUrl()
  // A wide screen makes room for the panel, so the cards re-flow: scroll so the person picked stays where they were on screen.
  const place = useRef<{ id: string; top: number } | null>(null)
  const cardTop = (id: string) => document.querySelector(`[data-card="${id}"]`)?.getBoundingClientRect().top
  const holdPlace = (id: string | null) => {
    const top = id ? cardTop(id) : undefined
    place.current = id && top !== undefined ? { id, top } : null
  }
  const openProfile = (id: string) => { holdPlace(id); panel.open(id) }
  const closeProfile = () => { holdPlace(panel.id); panel.close() }
  useEffect(() => {
    const held = place.current
    place.current = null
    const top = held ? cardTop(held.id) : undefined
    if (held && top !== undefined && Math.abs(top - held.top) > 1) window.scrollBy(0, top - held.top)
  }, [panel.id])
  const { statuses, next, crewNext, idle } = useLiveBoard(board)
  const q = query.trim()
  const found = searchDirectory(directory.entries, query)
  const staff = found.filter((e) => e.kind === 'staff')
  const contacts = found.filter((e) => e.kind !== 'staff')
  const hits: Record<Tab, number> = { staff: staff.length, contacts: contacts.length }
  const other: Tab = picked === 'staff' ? 'contacts' : 'staff'
  // A search finds anyone: with nothing on this tab, the tab with the match shows.
  const tab = q && hits[picked] === 0 && hits[other] > 0 ? other : picked
  // Nobody has a status when the company has team status off (lib/team-presence.ts).
  const live = Object.keys(statuses).length > 0
  // People who are on come first; without statuses, A-Z. Everyone is ordered, then the search picks from that order.
  const everyone = directory.entries.filter((e) => e.kind === 'staff')
  const sorted = live
    ? sortTeam(everyone.map((entry) => ({ name: entry.name, entry, status: statuses[entry.id]?.status ?? OFF }))).map((c) => c.entry)
    : [...everyone].sort((a, b) => a.name.localeCompare(b.name))
  // While someone's profile is open the cards keep their places: the once-a-minute status read never moves them under you.
  const held = useRef<string[]>([])
  const at = new Map(panel.id ? held.current.map((id, i) => [id, i]) : [])
  const order = at.size ? [...sorted].sort((a, b) => (at.get(a.id) ?? at.size) - (at.get(b.id) ?? at.size)) : sorted
  held.current = order.map((c) => c.id)
  const matched = new Set(staff.map((e) => e.id))
  const cards = order.filter((e) => matched.has(e.id))
  const hasContacts = directory.entries.some((e) => e.kind !== 'staff')

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
      <PageHeader
        title="Team directory"
        subtitle={live ? 'Who’s on, what they’re doing, and how to reach them.' : 'Names, roles and numbers in one place.'}
        back={{ href: '/today', label: 'Today' }}
        className="pb-0"
      />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        {hasContacts ? (
          <Segmented<Tab>
            label="Show"
            value={tab}
            items={[{ value: 'staff', label: `Staff ${hits.staff}` }, { value: 'contacts', label: `Contacts ${hits.contacts}` }]}
            onChange={(t) => {
              setPicked(t)
              if (q && hits[t] === 0) setQuery('')
            }}
          />
        ) : <span />}
        <div role="search" className="sm:w-80">
          <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name or number" aria-label="Search name, company or number" className="w-full placeholder:!text-gray-600" />
        </div>
      </div>
      {q ? <p role="status" className="text-ui-sm text-ink">{hits[tab]} {hits[tab] === 1 ? 'match' : 'matches'}</p> : null}
      {directory.failed.length > 0 ? (
        <p role="alert" className="rounded-ui border border-amber-300 bg-amber-50 p-3 text-ui-sm font-semibold text-amber-900">
          Could not load {directory.failed.map((k) => KIND_LABELS[k]).join(', ')}. Reload to try again.
        </p>
      ) : null}
      {hits[tab] > 0 && tab === 'staff' ? (
        <>
          {live && !q ? <Counts people={staff.map((e) => statuses[e.id]?.status ?? OFF)} /> : null}
          <ul aria-label="Staff" className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-4">
            {cards.map((e) => (
              <StaffCard key={e.id} entry={e} live={statuses[e.id]} next={next[e.id]} crew={crewNext?.[e.id]} idle={!!idle?.includes(e.id)} active={panel.id === e.id} onOpen={() => openProfile(e.id)} onAsk={openProfile} />
            ))}
          </ul>
        </>
      ) : hits[tab] > 0 ? (
        DIRECTORY_KINDS.filter((k) => k !== 'staff' && contacts.some((e) => e.kind === k)).map((k) => (
          <section key={k} aria-label={KIND_LABELS[k]} className="flex flex-col gap-2">
            <h2 className="text-ui-section font-semibold text-ink">{KIND_LABELS[k]}</h2>
            <ListCard>
              {contacts.filter((e) => e.kind === k).sort((a, b) => a.name.localeCompare(b.name)).map((e) => (
                <ContactRow key={e.id} entry={e} active={panel.id === e.id} onOpen={() => openProfile(e.id)} onAsk={openProfile} />
              ))}
            </ListCard>
          </section>
        ))
      ) : directory.entries.length === 0 ? (
        <EmptyState title="No one here yet" body="People, crews and suppliers appear here as they are added to the company." />
      ) : (
        <EmptyState title="No match" className="[&_p+p]:text-gray-700" body={q ? `Nothing for “${q}”.` : 'Nothing in this list.'} />
      )}
      {directory.customersLink && q.length >= 2 ? (
        <Link href={`/customers?q=${encodeURIComponent(q)}`} className="inline-flex min-h-[48px] items-center justify-center rounded-ui border border-surface-line bg-surface px-4 text-ui-base font-semibold text-ink">
          Search customers for “{q}”
        </Link>
      ) : null}
      <TeamProfilePanel id={panel.id} entry={directory.entries.find((e) => e.id === panel.id) ?? null} onClose={closeProfile} onOpen={openProfile} guard={panel.guard} />
    </div>
  )
}
