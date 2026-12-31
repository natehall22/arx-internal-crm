'use client'

import { ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { ContactButtons, dialHref } from '@/components/team/ContactButtons'
import PhotoThumb from '@/components/PhotoThumb'
import { EntryAvatar } from '@/components/team/EntryAvatar'
import { TEAM_TONE } from '@/components/team/TeamList'
import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Input } from '@/components/ui/field'
import { PhotoField } from '@/components/ui/photo-field'
import { PanelCard, SidePanel, useSidePanelDirty } from '@/components/ui/side-panel'
import { toast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import { KIND_ONE, phoneLabel, type DirectoryEntry } from '@/lib/directory'
import { formatPhoneDashed, mailtoHref } from '@/lib/format'
import type { createPanelGuard } from '@/lib/side-panel'
import type { TeamProfile } from '@/lib/team-profile'
import { twoStepResetConfirm } from '@/lib/two-step-reset-confirm'

const LINK = 'inline-flex min-h-[48px] items-center justify-center rounded-xl border border-theme-edge px-4 text-base font-semibold text-ink'
const ROW = 'flex min-h-tap items-center justify-between gap-3 border-t border-surface-line py-2 first:border-t-0'
const ACTION = 'min-h-[48px] w-full text-base'
const SHOWN_DEALS = 5

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <PanelCard title={title}>{children}</PanelCard>
}

const Empty = ({ children }: { children: ReactNode }) => <p className="py-1 text-ui-base text-ink-muted">{children}</p>

const digitsOnly = (v: string) => v.replace(/\D/g, '')

/** Your own number. Keyed by its owner and value where it is used, so it never carries another card's number. */
export function MyPhone({ phone, onSaved }: { phone: string; onSaved: () => void }) {
  const saved = phone ? formatPhoneDashed(phone) : ''
  const [value, setValue] = useState(saved)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const edited = digitsOnly(value) !== digitsOnly(saved)
  useSidePanelDirty(edited)
  const save = async () => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      const res = await fetch('/api/me/phone', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: value }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return void toast.error(data.error || 'Could not save')
      toast.success('Phone number saved')
      onSaved()
    } catch {
      toast.error('Could not save')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
  return (
    <Section title="My details">
      <div className="flex flex-col gap-2">
        <label className="field-label flex flex-col gap-1 text-ui-sm">
          My phone
          <Input type="tel" inputMode="tel" autoComplete="tel" value={value} onChange={(e) => setValue(e.target.value)} />
        </label>
        {edited ? <Button onClick={save} disabled={busy} className={ACTION}>Save number</Button> : null}
        <Link href="/settings?tab=notifications" className={LINK}>Notification settings</Link>
      </div>
    </Section>
  )
}

/** "Sales Rep · Staff · Charlotte", "Crew · Lead: Luis Ortega". */
export function heroLine(entry: DirectoryEntry): string {
  const one = KIND_ONE[entry.kind]
  if (entry.kind === 'crew' || entry.kind === 'sub') {
    const lead = entry.detail === 'Crew' || entry.detail === 'Subcontractor' ? null : `${entry.kind === 'crew' ? 'Lead' : 'Contact'}: ${entry.detail}`
    return [one, lead].filter(Boolean).join(' · ')
  }
  return Array.from(new Set([entry.detail, one, entry.team].filter(Boolean))).join(' · ')
}

/** The number and address as tappable rows (a long press copies them, as with any link). */
function ContactRows({ phone, email }: { phone: string | null; email: string | null }) {
  const tel = dialHref(phone)
  const mail = mailtoHref(email)
  const [local, domain] = (email ?? '').split('@')
  const row = 'look-plain panel-tile flex min-h-[56px] flex-col justify-center'
  const label = 'text-ui-sm text-ink-muted'
  const value = 'text-ui-lg font-semibold text-ink [overflow-wrap:anywhere]'
  if (!phone && !email) return <Empty>No phone or email saved</Empty>
  const phoneBody = phone ? <><span className={label}>Phone</span><span className={value}>{phoneLabel(phone)}</span></> : null
  const emailBody = email ? <><span className={label}>Email</span><span className={value}>{local}{domain ? <><wbr />@{domain}</> : null}</span></> : null
  return (
    <div className="flex flex-col gap-3">
      {phoneBody ? tel ? <a href={tel} className={row}>{phoneBody}</a> : <div className={row}>{phoneBody}</div> : null}
      {emailBody ? mail ? <a href={mail} className={row}>{emailBody}</a> : <div className={row}>{emailBody}</div> : null}
    </div>
  )
}

export function Details({ data, reload, onDeactivated, onOpen }: { data: TeamProfile; reload: () => void; onDeactivated: () => void; onOpen: (id: string) => void }) {
  const { entry, admin } = data
  // An empty day and an empty week are one short block, not two cards of zeros.
  const quiet = data.schedule?.length === 0 && !!(data.numbers || data.hours) && !(data.hours && parseFloat(data.hours) > 0) && Object.values(data.numbers ?? {}).every((n) => !n)
  const userId = entry.id.split(':')[1]
  const avatar = (url: string | null) => <EntryAvatar entry={entry} online={data.presence?.online ?? false} idle={data.presence?.tier === 'online'} size="xl" photo={url} />
  const busyRef = useRef(false)
  const [allDeals, setAllDeals] = useState(false)
  const act = async (url: string, method: string, body: unknown, done: string, after: () => void) => {
    if (busyRef.current) return
    busyRef.current = true
    try {
      const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const out = await res.json().catch(() => ({}))
      if (!res.ok) return void toast.error(out.error || 'That did not work')
      toast.success(done)
      after()
    } catch {
      toast.error('That did not work')
    } finally {
      busyRef.current = false
    }
  }
  const resetTwoStep = async () => {
    if (await confirmDialog(twoStepResetConfirm(entry.name))) await act('/api/admin/two-step', 'POST', { action: 'reset', userId }, 'Reset. They will set it up again at their next sign-in.', reload)
  }
  const deactivate = async () => {
    if (await confirmDialog({ title: `Deactivate ${entry.name}?`, description: `${entry.name} will no longer be able to sign in. Their records stay.`, confirmLabel: 'Deactivate', destructive: true })) await act('/api/admin/users', 'PUT', { id: userId, active: false }, `${entry.name} deactivated`, onDeactivated)
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col items-center gap-1 text-center">
        {data.photo?.canEdit ? (
          <PhotoField layout="thumb" center heic endpoint={`/api/sisu/people/${userId}/photo`} name={entry.name} imageUrl={data.photo.url} canEdit onChange={reload} picture={avatar} />
        ) : avatar(data.photo?.url ?? null)}
        <h2 className="break-words pt-1 text-2xl font-semibold text-ink">{entry.name}</h2>
        <p className="text-ui-base text-ink-muted">{heroLine(entry)}</p>
      </div>
      <ContactButtons name={entry.name} phone={entry.phone} email={entry.email} />
      {entry.note ? (
        entry.noteId ? (
          <button type="button" onClick={() => onOpen(entry.noteId as string)} className="flex min-h-tap items-center justify-between gap-3 rounded-ui border border-surface-line px-3 text-left text-ui-base font-semibold text-ink underline">
            {entry.note}<ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0" strokeWidth={1.75} />
          </button>
        ) : <p className="text-ui-base text-ink-muted">{entry.note}</p>
      ) : null}
      {entry.note && !entry.phone && !entry.email ? null : <ContactRows phone={entry.phone} email={entry.email} />}
      {entry.href ? <Link href={entry.href} className={LINK}>Open builder</Link> : null}

      {data.presence ? (
        <Section title="Now">
          <p className={cn('text-ui-base font-semibold', data.presence.tone === 'muted' ? 'text-ink-muted' : TEAM_TONE[data.presence.tone])}>{data.presence.text}</p>
        </Section>
      ) : null}

      {data.crew && data.crew.members.length > 0 ? (
        <Section title="Crew">
          <ul>
            {data.crew.members.map((m) => (
              <li key={m.name} className={ROW}>
                <span className="min-w-0"><b className="block text-ink">{m.name}</b>{m.status ? <span className={cn('text-ui-sm font-semibold', m.status.tone === 'muted' ? 'text-ink-muted' : TEAM_TONE[m.status.tone])}>{m.status.text}</span> : null}</span>
                {m.hours !== null ? <span className="shrink-0 text-ui-sm text-ink">{m.hours} this week</span> : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {quiet ? (
        <Section title="Today and this week">
          <Empty>Nothing scheduled today. {['doors', 'sits', 'sales'].filter(() => data.numbers).concat(data.hours ? ['hours'] : []).join(', ').replace(/^/, 'No ').replace(/, (?=[a-z]+$)/, ' or ')} this week.</Empty>
        </Section>
      ) : null}

      {data.schedule && !quiet ? (
        <Section title={data.scheduleIsCrews ? 'Crew’s schedule today' : 'Today'}>
          {data.schedule.length === 0 ? <Empty>Nothing scheduled today</Empty> : (
            <ul>
              {data.schedule.map((s, i) => {
                const body = (
                  <>
                    <span className="min-w-0"><b className="block text-ink">{s.what}</b>{s.where ? <span className="block break-words text-ui-sm text-ink-muted">{s.where}</span> : null}</span>
                    <span className="shrink-0 text-ui-sm text-ink">{s.time}</span>
                  </>
                )
                return <li key={i}>{s.href ? <Link href={s.href} className={ROW}>{body}</Link> : <div className={ROW}>{body}</div>}</li>
              })}
            </ul>
          )}
        </Section>
      ) : null}

      {(data.numbers || data.hours) && !quiet ? (
        <Section title="This week">
          {data.hours ? <p className={ROW}><span className="text-ink-muted">Hours clocked</span><b className="text-ink">{data.hours}</b></p> : null}
          {data.numbers ? (
            <dl className="grid grid-cols-3 gap-2 text-center">
              {([['Doors', data.numbers.doors], ['Sits', data.numbers.sits], ['Sales', data.numbers.sales]] as const).map(([label, n]) => (
                <div key={label} className="look-plain panel-tile">
                  <dt className="text-ui-sm text-ink-muted">{label}</dt>
                  <dd className="text-ui-xl font-semibold text-ink">{n}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </Section>
      ) : null}

      {data.deals ? (
        <Section title={`Open deals (${data.deals.count})`}>
          {data.deals.rows.length === 0 ? <Empty>No open deals</Empty> : (
            <ul>
              {data.deals.rows.slice(0, allDeals ? undefined : SHOWN_DEALS).map((d) => (
                <li key={d.href}><Link href={d.href} className={ROW}><span className="min-w-0 break-words font-semibold text-ink">{d.label}</span><ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0" strokeWidth={1.75} /></Link></li>
              ))}
            </ul>
          )}
          {!allDeals && data.deals.rows.length > SHOWN_DEALS ? (
            <Button variant="secondary" className={ACTION} onClick={() => setAllDeals(true)}>See all {data.deals.count} deals</Button>
          ) : data.deals.count > data.deals.rows.length && data.deals.rows.length > 0 ? (
            <Empty>Showing the latest {data.deals.rows.length}</Empty>
          ) : null}
        </Section>
      ) : null}

      {data.crew?.photos ? (
        <Section title="Recent completion photos">
          {data.crew.photos.length === 0 ? <Empty>No photos yet</Empty> : (
            <ul className="grid grid-cols-4 gap-2">
              {data.crew.photos.map((src, i) => (
                <li key={src}>
                  <a href={src} target="_blank" rel="noreferrer">
                    <PhotoThumb preview={data.crew!.thumbs?.[i]} full={src} alt={`Completion photo ${i + 1}`} className="aspect-square w-full rounded-ui object-cover" />
                  </a>
                </li>
              ))}
            </ul>
          )}
        </Section>
      ) : null}

      {data.activity ? (
        <Section title="Recent activity">
          {data.activity.length === 0 ? <Empty>No notes or calls logged</Empty> : (
            <ul>
              {data.activity.map((a, i) => {
                const body = <><span className="font-semibold text-ink">{a.label}</span><span className="shrink-0 text-ui-sm text-ink-muted">{a.at}</span></>
                return <li key={i}>{a.href ? <Link href={a.href} className={ROW}>{body}</Link> : <div className={ROW}>{body}</div>}</li>
              })}
            </ul>
          )}
        </Section>
      ) : null}

      {data.mine ? <MyPhone key={`${entry.id}:${data.mine.phone}`} phone={data.mine.phone} onSaved={reload} /> : null}

      {admin ? (
        <Section title="Manage">
          <div className="flex flex-col gap-2 border-t border-surface-line pt-2">
            {admin.editHref ? <Link href={admin.editHref} className={LINK}>Edit role & permissions</Link> : null}
            {admin.payHref ? <Link href={admin.payHref} className={LINK}>Pay plan</Link> : null}
            {admin.resetTwoStep ? <Button variant="secondary" className={ACTION} onClick={resetTwoStep}>Reset two-step sign-in</Button> : null}
            {admin.deactivate ? (
              <div className="mt-4 border-t border-surface-line pt-4">
                <Button variant="secondary" className={cn(ACTION, 'border-red-700 text-red-800')} onClick={deactivate}>Deactivate</Button>
              </div>
            ) : null}
          </div>
        </Section>
      ) : null}
    </div>
  )
}

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; data: TeamProfile }

/** The card's profile (the ONE record panel: right column, whole screen on a phone; ?open=<card id>). */
export function TeamProfilePanel({ id, entry, onClose, onOpen, guard }: { id: string | null; entry: DirectoryEntry | null; onClose: () => void; onOpen: (id: string) => void; guard: ReturnType<typeof createPanelGuard> }) {
  const router = useRouter()
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [version, setVersion] = useState(0)

  useEffect(() => {
    if (!id) return
    let live = true
    setLoad((l) => (l.state === 'ready' && l.data.entry.id === id ? l : { state: 'loading' }))
    fetch(`/api/team/profile?id=${encodeURIComponent(id)}`, { cache: 'no-store' })
      .then(async (res) => {
        if (!live) return
        if (!res.ok) return setLoad({ state: 'error', message: res.status === 404 ? 'This person is not on your list.' : 'Could not load. Try again.' })
        const data = (await res.json()) as TeamProfile
        if (live) setLoad({ state: 'ready', data })
      })
      .catch(() => live && setLoad({ state: 'error', message: 'Could not load. Try again.' }))
    return () => {
      live = false
    }
  }, [id, version])

  const data = load.state === 'ready' && load.data.entry.id === id ? load.data : null
  return (
    <SidePanel open={!!id} onClose={onClose} title={entry?.name ?? data?.entry.name ?? 'Profile'} floatingClose guard={guard} recordKey={id ?? undefined} returnFocusSelector={id ? `[data-card="${id}"]` : undefined}>
      {data ? (
        <Details
          key={data.entry.id}
          data={data}
          onOpen={onOpen}
          reload={() => {
            setVersion((v) => v + 1)
            router.refresh()
          }}
          onDeactivated={() => {
            onClose()
            router.refresh()
          }}
        />
      ) : load.state === 'error' ? (
        <p role="alert" className="text-ui-base font-semibold text-ink">{load.message}</p>
      ) : (
        <p className="text-ui-base text-ink">Loading…</p>
      )}
    </SidePanel>
  )
}
