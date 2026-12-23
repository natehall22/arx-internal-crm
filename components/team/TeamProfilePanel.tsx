'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { ContactButtons } from '@/components/team/ContactButtons'
import { Avatar, TEAM_TONE } from '@/components/team/TeamList'
import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Input } from '@/components/ui/field'
import { SidePanel, useSidePanelDirty } from '@/components/ui/side-panel'
import { toast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import { KIND_LABELS, type DirectoryEntry } from '@/lib/directory'
import { formatPhoneDashed } from '@/lib/format'
import type { createPanelGuard } from '@/lib/side-panel'
import type { TeamProfile } from '@/lib/team-profile'
import { twoStepResetConfirm } from '@/lib/two-step-reset-confirm'

const LINK = 'inline-flex min-h-[48px] items-center justify-center rounded-ui border border-gray-300 bg-white px-4 text-base font-semibold text-[#2c2c2a]'
const ROW = 'flex min-h-tap items-center justify-between gap-3 border-t border-surface-line py-2'

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col">
      <h2 className="pb-1 text-ui-lg font-bold text-ink">{title}</h2>
      {children}
    </section>
  )
}

const Empty = ({ children }: { children: ReactNode }) => <p className="border-t border-surface-line py-2 text-ui-base text-ink-muted">{children}</p>

function MyPhone({ phone, onSaved }: { phone: string; onSaved: () => void }) {
  const [value, setValue] = useState(phone)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  useSidePanelDirty(value !== phone)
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
      <label className="flex flex-col gap-1 text-ui-base font-semibold text-ink">
        My phone
        <Input type="tel" inputMode="tel" autoComplete="tel" value={value} onChange={(e) => setValue(e.target.value)} />
      </label>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button onClick={save} disabled={busy || value === phone}>Save number</Button>
        <Link href="/settings?tab=notifications" className={LINK}>Notification settings</Link>
      </div>
    </Section>
  )
}

function Details({ data, reload, onDeactivated }: { data: TeamProfile; reload: () => void; onDeactivated: () => void }) {
  const { entry, admin } = data
  const userId = entry.id.split(':')[1]
  const busyRef = useRef(false)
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
    if (await confirmDialog({ title: `Deactivate ${entry.name}?` })) await act('/api/admin/users', 'PUT', { id: userId, active: false }, `${entry.name} deactivated`, onDeactivated)
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center gap-3">
        <Avatar name={entry.name} online={data.presence?.online ?? false} size="md" />
        <div className="min-w-0">
          <p className="break-words text-ui-base font-semibold text-ink">{entry.detail}</p>
          <p className="text-ui-sm text-ink-muted">{[KIND_LABELS[entry.kind], entry.team].filter(Boolean).join(' · ')}</p>
          {entry.phone ? <p className="text-ui-base text-ink">{formatPhoneDashed(entry.phone)}</p> : null}
          {entry.email ? <p className="break-all text-ui-sm text-ink">{entry.email}</p> : null}
        </div>
      </div>
      <ContactButtons name={entry.name} phone={entry.phone} email={entry.email} />
      {entry.note ? <p className="text-ui-base text-ink-muted">{entry.note}</p> : null}
      {entry.href ? <Link href={entry.href} className={LINK}>Open builder</Link> : null}

      {data.presence ? (
        <Section title="Now">
          <p className={cn('border-t border-surface-line py-2 text-ui-base font-semibold', TEAM_TONE[data.presence.tone])}>{data.presence.text}</p>
        </Section>
      ) : null}

      {data.crew && data.crew.members.length > 0 ? (
        <Section title="Crew">
          <ul>
            {data.crew.members.map((m) => (
              <li key={m.name} className={ROW}>
                <span className="min-w-0"><b className="block text-ink">{m.name}</b>{m.status ? <span className="text-ui-sm text-ink-muted">{m.status}</span> : null}</span>
                {m.hours !== null ? <span className="shrink-0 text-ui-sm text-ink">{m.hours} this week</span> : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {data.schedule ? (
        <Section title="Today">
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

      {data.numbers ? (
        <Section title="This week">
          <dl className="grid grid-cols-3 gap-2 text-center">
            {([['Doors', data.numbers.doors], ['Sits', data.numbers.sits], ['Sales', data.numbers.sales]] as const).map(([label, n]) => (
              <div key={label} className="rounded-ui border border-surface-line p-2">
                <dt className="text-ui-sm text-ink-muted">{label}</dt>
                <dd className="text-ui-xl font-bold text-ink">{n}</dd>
              </div>
            ))}
          </dl>
        </Section>
      ) : null}

      {data.deals ? (
        <Section title={`Open deals (${data.deals.count})`}>
          {data.deals.rows.length === 0 ? <Empty>No open deals</Empty> : (
            <ul>
              {data.deals.rows.map((d) => (
                <li key={d.href}><Link href={d.href} className={ROW}><span className="min-w-0 break-words font-semibold text-ink">{d.label}</span><span aria-hidden="true">›</span></Link></li>
              ))}
            </ul>
          )}
        </Section>
      ) : null}

      {data.crew?.photos ? (
        <Section title="Recent completion photos">
          {data.crew.photos.length === 0 ? <Empty>No photos yet</Empty> : (
            <ul className="grid grid-cols-4 gap-2">
              {data.crew.photos.map((src, i) => (
                <li key={src}>
                  <a href={src} target="_blank" rel="noreferrer">
                    {/* eslint-disable-next-line @next/next/no-img-element -- signed private file, not an optimizable asset */}
                    <img src={src} alt={`Completion photo ${i + 1}`} loading="lazy" className="aspect-square w-full rounded-ui object-cover" />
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

      {data.mine ? <MyPhone phone={data.mine.phone} onSaved={reload} /> : null}

      {admin ? (
        <Section title="Manage">
          <div className="flex flex-col gap-2 border-t border-surface-line pt-2">
            {admin.editHref ? <Link href={admin.editHref} className={LINK}>Edit role & permissions</Link> : null}
            {admin.payHref ? <Link href={admin.payHref} className={LINK}>Pay plan</Link> : null}
            {admin.resetTwoStep ? <Button variant="secondary" onClick={resetTwoStep}>Reset two-step sign-in</Button> : null}
            {admin.deactivate ? <Button variant="danger" onClick={deactivate}>Deactivate</Button> : null}
          </div>
        </Section>
      ) : null}
    </div>
  )
}

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; data: TeamProfile }

/** The card's profile (the ONE record panel: right column, whole screen on a phone; ?open=<card id>). */
export function TeamProfilePanel({ id, entry, onClose, guard }: { id: string | null; entry: DirectoryEntry | null; onClose: () => void; guard: ReturnType<typeof createPanelGuard> }) {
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
    <SidePanel open={!!id} onClose={onClose} title={entry?.name ?? data?.entry.name ?? 'Profile'} guard={guard} recordKey={id ?? undefined} returnFocusSelector={id ? `[data-card="${id}"]` : undefined}>
      {data ? (
        <Details
          key={data.entry.id}
          data={data}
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
