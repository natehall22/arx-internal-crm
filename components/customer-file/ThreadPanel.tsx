'use client'

import { useOrgBrandNames, useOrgFeatures, useRoofingWord } from '@/hooks/useOrgFeatures'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'next/navigation'

import { TextBlockedNotice, useTextStatus } from '@/components/customer/TextCustomer'
import RemindButton, { type NoteSource, type TaskPrefill } from '@/components/reminders/RemindButton'
import { Badge } from '@/components/ui'
import { Segmented } from '@/components/ui/segmented'
import { MoreMenu } from '@/components/ui/more-menu'
import { useSidePanelDirty } from '@/components/ui/side-panel'
import { STAFF_TEXT_MAX } from '@/lib/sms/compliance'
import type { TextDelivery } from '@/lib/sms/delivery'
import { noteMentionHighlightRegex } from '@/lib/note-mentions'
import { useActiveSection } from '@/lib/customer-file/active-section'
import { surfaceOfSection } from '@/lib/customer-file/sections'
import { audienceAfterCustomerSend, composerReplyStart, customerNotice, customerReplyLine, INTERNAL_NOTICE, isCustomerThreadMessage, looksLikePricing, type Audience } from '@/lib/threads/visibility'
import type { ThreadMessage } from '@/lib/threads/get-thread'

type Payload = {
  /** Texting is on for this company: "To customer" can be sent by text, and sent texts show delivery. */
  texting?: boolean
  /** What "To customer" does for this company: shown in the portal / emailed. */
  customerPortal?: boolean
  customerEmail?: boolean
  /** The deal has a customer to send to (false: "To customer" is never the starting audience). */
  hasCustomer?: boolean
  textDeliveries?: Record<string, TextDelivery>
  messages: ThreadMessage[]
  pinned: ThreadMessage[]
  nextBefore: string | null
  hiddenSalesCount: number
  writable: Audience[]
  defaultAudience: Audience
  defaultAudiences?: Partial<Record<ThreadSurface, Audience>>
  canAllowSetters: boolean
  canPin: boolean
  canPinOwn?: boolean
  viewerId: string
  isOwner: boolean
  seesSalesHistoryChip: boolean
  /** Names of the people listed on the private notes in this payload. */
  privateNames?: Record<string, string>
}

const AT_TAIL = new RegExp("@([\\p{L}' -]{0,30})$", 'u')
const AUDIENCE_LABEL: Record<Audience, string> = { team: 'Team', sales: 'Sales', production: 'Production', crew: 'Crew', customer: 'To customer', private: 'Private' }
const AUDIENCE_HINT: Record<Audience, string> = {
  team: 'Everyone on this deal',
  sales: 'The sales side. Ops can look it up.',
  production: 'Operations and owners.',
  crew: 'Crew will see this on their link',
  customer: 'The customer sees this',
  private: 'Only you, owners and the people you pick below',
}
const AUDIENCE_TONE: Record<Audience, 'neutral' | 'info' | 'warning' | 'accent'> = { team: 'neutral', sales: 'accent', production: 'info', crew: 'warning', customer: 'warning', private: 'neutral' }

/** Timeline filter chips. Money = pricing-flagged rows, offered only to people who see money (the server already hides what they may not read). */
export type TimelineChip = 'all' | 'notes' | 'calls' | 'money' | 'job'
export function matchesChip(m: Pick<ThreadMessage, 'type' | 'audience' | 'restricted_pricing'>, chip: TimelineChip): boolean {
  switch (chip) {
    case 'all': return true
    case 'calls': return m.type === 'call' || m.type === 'text' || m.type === 'email' || m.type === 'visit'
    case 'notes': return m.type !== 'call' && m.type !== 'text' && m.type !== 'email' && m.type !== 'visit'
    case 'money': return m.restricted_pricing
    case 'job': return m.audience === 'production' || m.audience === 'crew'
  }
}

/** Newest-first union by id (a poll refreshes the head; older pages stay). */
function mergeMessages(head: ThreadMessage[], rest: ThreadMessage[]): ThreadMessage[] {
  const seen = new Set<string>()
  const out: ThreadMessage[] = []
  for (const m of [...head, ...rest]) if (!seen.has(m.id)) { seen.add(m.id); out.push(m) }
  return out.sort((a, b) => b.created_at.localeCompare(a.created_at))
}

export type ThreadSurface = 'sales' | 'job' | 'overview' | 'other'

/** "Private — you, owners, Sam, Lee": who can read it, from the reader's side. */
export function privateLabel(m: { visible_user_ids: string[] }, data: { viewerId: string; privateNames?: Record<string, string> }): string {
  const others = m.visible_user_ids.filter((id) => id !== data.viewerId).map((id) => data.privateNames?.[id] ?? 'Someone')
  return ['Private — you', 'owners', ...others].join(', ')
}

function when(iso: string) {
  const d = new Date(iso)
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function renderBody(text: string) {
  const re = noteMentionHighlightRegex()
  const out: React.ReactNode[] = []
  let last = 0
  let m: RegExpExecArray | null
  let i = 0
  while ((m = re.exec(text))) {
    const start = m.index + m[1].length
    out.push(text.slice(last, start))
    out.push(<strong key={i++} className="font-semibold text-ink">@{m[2]}</strong>)
    last = start + 1 + m[2].length
  }
  out.push(text.slice(last))
  return out
}

/** The audience a fresh composer starts on for the place the person is working in (falls back to the read's own default). */
export function startAudienceFor(data: Pick<Payload, 'defaultAudience' | 'defaultAudiences'>, surface: ThreadSurface): Audience {
  return data.defaultAudiences?.[surface] ?? data.defaultAudience
}

/** The deal's conversation: one thread, audiences enforced on the server. `inline` is the fixed-height box beside the file, `latest` the phone file's newest two ("Earlier notes" opens the rest), `sheet` the bottom sheet, `page` a full block. */
export default function ThreadPanel({ customerId, dealId, variant = 'inline', canSeeMoney = false, surface: stageSurface = 'other', prefill, pinnedAbove = false }: { customerId: string; dealId: string; variant?: 'inline' | 'page' | 'sheet' | 'latest'; canSeeMoney?: boolean; /** The section the person is working in (the one that owns the deal's current step), from the server: not the URL. */ surface?: ThreadSurface; /** The page's header already shows the pinned alerts. */ pinnedAbove?: boolean; /** A drafted "To customer" message the person reviews and sends themselves (the Schedule's "Let Bill know?"). Never sent for them. */ prefill?: { customerBody: string } }) {
  const params = useParams() as { messageId?: string }
  const highlightId = params?.messageId ?? null
  // The section the person is in only picks the STARTING audience of an untouched composer (client side, from defaults the read
  // already carries). It is never part of the read, so moving between sections refetches nothing.
  const activeSection = useActiveSection()
  const surface: ThreadSurface = stageSurface
  const startSurface: ThreadSurface = activeSection ? surfaceOfSection(activeSection) : stageSurface

  const [data, setData] = useState<Payload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [scope, setScope] = useState<'deal' | 'customer'>('deal')
  const [humanOnly, setHumanOnly] = useState(true)
  const [salesHistory, setSalesHistory] = useState(false)
  const [chip, setChip] = useState<TimelineChip>('all')
  const [loadingMore, setLoadingMore] = useState(false)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  // `latest`: only the newest two until asked for the rest. A link to one message opens them all.
  const [opened, setOpened] = useState(false)
  const brief = variant === 'latest' && !opened && !highlightId
  const scrolled = useRef<string | null>(null)
  const jumped = useRef(false)
  const extraPages = useRef(0)

  const qs = useMemo(() => {
    const q = new URLSearchParams({ scope, surface })
    if (humanOnly) q.set('humanOnly', '1')
    if (salesHistory) q.set('audience', 'sales,team,production,crew')
    return q.toString()
  }, [scope, surface, humanOnly, salesHistory])

  const load = useCallback(async () => {
    try {
      // `around` (deep link) only positions the FIRST page; polls and reloads after that use the normal newest-first page.
      const around = !jumped.current && highlightId ? `&around=${encodeURIComponent(highlightId)}` : ''
      const res = await fetch(`/api/threads/${dealId}/messages?${qs}${around}`, { cache: 'no-store' })
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not load notes')
      const payload: Payload = await res.json()
      if (around) jumped.current = true
      // Don't throw away pages the user loaded with "Earlier notes" on every poll.
      setData((prev) => (prev && extraPages.current > 0 && !around ? { ...payload, messages: mergeMessages(payload.messages, prev.messages), nextBefore: prev.nextBefore } : payload))
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load notes')
    }
  }, [dealId, qs])

  // Two notes glanced at on the way down the page are not "read": that waits until the rest is opened.
  useEffect(() => {
    if (!brief) void fetch(`/api/threads/${dealId}/read`, { method: 'POST' })
  }, [brief, dealId, qs])

  useEffect(() => {
    extraPages.current = 0
    load()
    const t = setInterval(() => { if (document.visibilityState === 'visible') load() }, 20000)
    return () => clearInterval(t)
  }, [load])

  // Jump to the message a deep link / search result points at, and flash it.
  useEffect(() => {
    if (!highlightId || !data || scrolled.current === highlightId) return
    const el = document.getElementById(`m-${highlightId}`)
    if (el) {
      scrolled.current = highlightId
      el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }, [highlightId, data])

  async function loadMore() {
    if (!data?.nextBefore) return
    setLoadingMore(true)
    try {
      const res = await fetch(`/api/threads/${dealId}/messages?${qs}&before=${encodeURIComponent(data.nextBefore)}`, { cache: 'no-store' })
      if (res.ok) {
        const more: Payload = await res.json()
        extraPages.current += 1
        setData({ ...data, messages: mergeMessages(data.messages, more.messages), nextBefore: more.nextBefore })
      }
    } finally {
      setLoadingMore(false)
    }
  }

  async function act(id: string, body: Record<string, unknown>) {
    const res = await fetch(`/api/threads/messages/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    if (!res.ok) setError((await res.json().catch(() => ({}))).error || 'That did not work')
    await load()
  }

  // Collapse runs of system rows into one gray line between human messages.
  const rows = useMemo(() => {
    const out: Array<{ kind: 'msg'; m: ThreadMessage } | { kind: 'sys'; id: string; items: ThreadMessage[] }> = []
    for (const m of (data?.messages ?? []).filter((x) => matchesChip(x, chip))) {
      if (m.origin === 'system') {
        const prev = out[out.length - 1]
        if (prev?.kind === 'sys') prev.items.push(m)
        else out.push({ kind: 'sys', id: m.id, items: [m] })
      } else out.push({ kind: 'msg', m })
    }
    return out
  }, [data, chip])

  const [replyTo, setReplyTo] = useState<ThreadMessage | null>(null)
  // "+ Task" / "Make task": the ONE task sheet (RemindButton), owned here so the composer and every note use the same one.
  const taskRef = useRef<((prefill?: TaskPrefill) => void) | null>(null)
  const noteSource = useRef<NoteSource | null>(null)
  const makeTask = useOrgFeatures().reminders
    ? (source: NoteSource, prefill: TaskPrefill) => {
        noteSource.current = source
        taskRef.current?.(prefill)
      }
    : null
  // Nothing written yet: the panel is as small as what it holds, not a tall blank.
  const empty = !!data && data.messages.length === 0 && !data.pinned.length
  // On the Customer File an empty card is one line until asked for; never when sales history is hidden or an older page is waiting.
  const oneLine = empty && !data.hiddenSalesCount && !data.nextBefore && !opened && !highlightId && !prefill && (variant === 'inline' || variant === 'latest')
  const section = useRef<HTMLElement>(null)
  useEffect(() => {
    if (opened) section.current?.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')?.focus({ preventScroll: true })
  }, [opened])
  const viewMenu = (
    <MoreMenu
      label="View"
      items={[
        { key: 'scope', label: scope === 'deal' ? 'Show all deals' : 'Show this deal only', onSelect: () => setScope(scope === 'deal' ? 'customer' : 'deal') },
        { key: 'updates', label: humanOnly ? 'Show updates' : 'Hide updates', onSelect: () => setHumanOnly(!humanOnly) },
        ...(data?.seesSalesHistoryChip ? [{ key: 'sales', label: `${salesHistory ? 'Hide' : 'Show'} sales history${data.hiddenSalesCount && !salesHistory ? ` (${data.hiddenSalesCount})` : ''}`, onSelect: () => setSalesHistory(!salesHistory) }] : []),
      ]}
    />
  )
  if (oneLine) {
    return (
      <section aria-label="Notes" className="look-card flex items-center justify-between gap-3 rounded-card border border-surface-line bg-surface px-4 py-2 shadow-card">
        <h2 className="look-card-title mr-auto text-ui-section font-semibold text-ink">Notes</h2>
        {viewMenu}
        {data.writable.length > 0
          ? <button type="button" data-add-note onClick={() => setOpened(true)} className="min-h-tap rounded-ui border border-surface-line bg-surface px-3 text-ui-sm font-semibold text-ink hover:bg-inset">Add a note</button>
          : <p className="flex min-h-tap items-center text-ui-sm text-ink-muted">No notes yet.</p>}
      </section>
    )
  }
  return (
    <section ref={section} aria-label="Notes" className={variant === 'inline' ? `${empty ? '' : 'h-[44rem] '}look-card flex flex-col rounded-card border border-surface-line bg-surface shadow-card` : variant === 'sheet' ? 'flex min-h-0 flex-1 flex-col bg-surface' : 'look-card rounded-card border border-surface-line bg-surface shadow-card'}>
      <header className="shrink-0 border-b border-surface-line p-3">
        <div className="flex items-center gap-2">
          {/* The sheet already has its "Notes" title. */}
          <h2 className={variant === 'sheet' ? 'sr-only' : 'look-card-title mr-auto text-ui-section font-semibold text-ink'}>Notes</h2>
          {viewMenu}
        </div>
        {brief ? null : <Segmented
          label="Filter the timeline"
          className="mt-2 flex"
          value={chip}
          onChange={setChip}
          items={(['all', 'notes', 'calls', ...(canSeeMoney ? (['money'] as const) : []), 'job'] as TimelineChip[]).map((c) => ({ value: c, label: c === 'all' ? 'All' : c === 'notes' ? 'Notes' : c === 'calls' ? 'Calls' : c === 'money' ? 'Money' : 'Job' }))}
        />}
      </header>

      {error && <p role="alert" className="m-3 rounded-ui bg-red-50 p-3 text-ui-sm text-danger">{error}</p>}

      <div className={variant === 'page' || variant === 'latest' ? 'p-3' : 'min-h-0 flex-1 overflow-y-auto p-3'}>
        {!data && !error && <p className="text-ui-sm text-ink-muted">Loading…</p>}
        {/* The file's header already shows (and unpins) the first three pins, so nothing is said twice. */}
        {(pinnedAbove ? data?.pinned.slice(3) : data?.pinned)?.map((p) => (
          <div key={`pin-${p.id}`} className="mb-2 rounded-ui border-l-4 border-amber-600 bg-amber-50 p-3 text-ui-sm text-ink">
            <span className="font-semibold">Pinned · </span>{renderBody(p.body)}
            {data?.canPin && <button type="button" onClick={() => act(p.id, { action: 'unpin' })} className="ml-2 min-h-tap min-w-tap text-ui-sm font-semibold text-ink underline">Unpin</button>}
          </div>
        ))}
        {data && rows.length === 0 && <p className="text-ui-sm text-ink-muted">No notes yet. Be the first.</p>}
        <ul className="space-y-3">
          {(brief ? rows.filter((r) => r.kind === 'msg').slice(0, 2) : rows).map((r) =>
            r.kind === 'sys' ? (
              <li key={r.id} className="text-center">
                <button type="button" onClick={() => setExpanded({ ...expanded, [r.id]: !expanded[r.id] })} className="min-h-tap rounded-full bg-surface-subtle px-3 text-ui-sm text-ink-muted">
                  ⟳ {r.items.length} update{r.items.length === 1 ? '' : 's'} {expanded[r.id] ? '▾' : '▸'}
                </button>
                {expanded[r.id] && (
                  <ul className="mt-1 space-y-1 text-left text-ui-sm text-ink-muted">
                    {r.items.map((s) => <li key={s.id}>{when(s.created_at)} · {s.body}</li>)}
                  </ul>
                )}
              </li>
            ) : (
              <MessageBubble key={r.m.id} m={r.m} data={data!} highlighted={r.m.id === highlightId} onAct={act} onReply={() => setReplyTo(r.m)} onTask={makeTask ? () => makeTask({ prepare: async () => ({ id: r.m.id }), onSaved: () => void load() }, { body: r.m.body, assigneeId: r.m.mentioned_user_ids?.[0] }) : null} parent={data!.messages.find((x) => x.id === r.m.reply_to_id) ?? null} />
            )
          )}
        </ul>
        {brief && data && (rows.filter((r) => r.kind === 'msg').length > 2 || data.nextBefore) ? (
          <button type="button" onClick={() => setOpened(true)} className="mt-3 min-h-tap w-full rounded-ui border border-surface-line text-ui-sm font-semibold text-ink">Earlier notes</button>
        ) : null}
        {!brief && data?.nextBefore && (
          <button type="button" onClick={loadMore} disabled={loadingMore} className="mt-3 min-h-tap w-full rounded-ui border border-surface-line text-ui-sm text-ink">
            {loadingMore ? 'Loading…' : 'Earlier notes'}
          </button>
        )}
      </div>

      {data && data.writable.length > 0 && (!brief || replyTo) && (
        <Composer dealId={dealId} data={data} startSurface={startSurface} replyTo={replyTo} onClearReply={() => setReplyTo(null)} onSent={load} prefill={prefill} onTask={makeTask} />
      )}
      <RemindButton
        hideTrigger
        startRef={taskRef}
        target={customerId ? { customerId } : undefined}
        note={{
          prepare: async (task) => (await noteSource.current?.prepare(task)) ?? { error: 'Nothing to make a task from' },
          onSaved: () => noteSource.current?.onSaved?.(),
          onClose: () => noteSource.current?.onClose?.(),
          get sends() {
            return noteSource.current?.sends
          },
        }}
      />
    </section>
  )
}

function MessageBubble({ m, data, highlighted, onAct, onReply, onTask, parent }: { m: ThreadMessage; data: Payload; highlighted: boolean; onAct: (id: string, b: Record<string, unknown>) => void; onReply: () => void; onTask: (() => void) | null; parent: ThreadMessage | null }) {
  const brandNames = useOrgBrandNames()
  const mine = m.user_id === data.viewerId
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(m.body)
  const [menu, setMenu] = useState(false)
  useSidePanelDirty(editing && text !== m.body)
  if (m.deleted) {
    return <li id={`m-${m.id}`} className="text-ui-sm italic text-ink-muted">Message removed</li>
  }
  return (
    <li id={`m-${m.id}`} data-fix={`message:${m.id}`} className={`rounded-ui border p-3 ${highlighted ? 'border-brand-700 bg-brand-50' : 'border-surface-line bg-surface'}`}>
      <div className="flex flex-wrap items-center gap-2 text-ui-sm text-ink-muted">
        <span className="font-semibold text-ink">{m.author_name ?? brandNames.shortName}</span>
        <span>{when(m.created_at)}</span>
        {m.audience === 'private' ? (
          <Badge tone="neutral">
            <svg aria-hidden="true" viewBox="0 0 16 16" className="mr-1 inline h-3.5 w-3.5 align-[-2px]" fill="none" stroke="currentColor" strokeWidth="1.6"><rect x="3" y="7" width="10" height="7" rx="1.5" /><path d="M5.5 7V5a2.5 2.5 0 015 0v2" /></svg>
            {privateLabel(m, data)}
          </Badge>
        ) : m.audience && m.audience !== 'team' && <Badge tone={AUDIENCE_TONE[m.audience]}>{AUDIENCE_LABEL[m.audience]}</Badge>}
        {m.via === 'portal' && <Badge tone="accent">From customer portal</Badge>}
        {m.via === 'sms' && <Badge tone="info">By text</Badge>}
        {data.textDeliveries?.[m.id] && (
          <span className={data.textDeliveries[m.id].state === 'failed' || data.textDeliveries[m.id].state === 'not_sent' ? 'font-semibold text-danger' : 'font-semibold text-ink'} title={data.textDeliveries[m.id].detail ?? undefined}>
            {data.textDeliveries[m.id].label}
            {data.textDeliveries[m.id].detail && data.textDeliveries[m.id].state !== 'delivered' ? `: ${data.textDeliveries[m.id].detail}` : ''}
          </span>
        )}
        {m.restricted_pricing && <Badge tone="warning">Pricing</Badge>}
        {m.priority === 'needs_reply' && <Badge tone="info">Needs reply</Badge>}
        {m.priority === 'urgent' && <Badge tone="danger">Urgent</Badge>}
        {m.legacy && <Badge>Old note</Badge>}
        {m.edited_at && <span>edited</span>}
      </div>
      {parent && <p className="mt-1 border-l-2 border-surface-line pl-2 text-ui-sm text-ink-muted">{parent.author_name}: {parent.body.slice(0, 80)}</p>}
      {editing ? (
        <div className="mt-2">
          <textarea value={text} onChange={(e) => setText(e.target.value)} className="w-full rounded-ui border border-surface-line p-2 text-ui-base text-ink" rows={3} />
          <button type="button" className="min-h-tap px-3 text-ui-sm font-semibold text-ink" onClick={() => { onAct(m.id, { action: 'edit', body: text }); setEditing(false) }}>Save</button>
          <button type="button" className="min-h-tap px-3 text-ui-sm text-ink" onClick={() => setEditing(false)}>Cancel</button>
        </div>
      ) : (
        <p className="mt-1 whitespace-pre-wrap break-words text-ui-base text-ink">{renderBody(m.body)}</p>
      )}
      {!m.synthetic && (<>
      <div className="mt-1 flex flex-wrap gap-1 text-ui-sm">
        {!(m.audience === 'private' && !data.writable.includes('private')) && <button type="button" onClick={onReply} className="min-h-tap px-2 font-semibold text-ink">{isCustomerThreadMessage(m) && data.writable.includes('customer') ? 'Reply to customer' : 'Reply'}</button>}
        <button type="button" onClick={() => setMenu(!menu)} aria-expanded={menu} className="min-h-tap px-2 text-ink-muted">More</button>
      </div>
      {menu && (
        <div className="flex flex-wrap gap-1 text-ui-sm">
          {onTask && (m.priority === 'needs_reply' || m.priority === 'urgent') && <button type="button" className="min-h-tap px-2 font-semibold text-ink" onClick={() => { setMenu(false); onTask() }}>Make task</button>}
          {mine && <button type="button" className="min-h-tap px-2 text-ink" onClick={() => { setEditing(true); setMenu(false) }}>Edit</button>}
          {(data.canPin || (data.canPinOwn && mine)) && <button type="button" className="min-h-tap px-2 text-ink" onClick={() => onAct(m.id, { action: 'pin', scope: 'customer' })}>Pin to customer</button>}
          {(data.canPin || (data.canPinOwn && mine)) && <button type="button" className="min-h-tap px-2 text-ink" onClick={() => onAct(m.id, { action: 'pin', scope: 'deal' })}>Pin to deal</button>}
          {data.writable.includes('production') && m.audience && m.audience !== 'production' && m.audience !== 'private' && data.isOwner && <button type="button" className="min-h-tap px-2 text-ink" onClick={() => onAct(m.id, { action: 'reclassify', audience: 'production' })}>Make Production</button>}
          {(mine || data.isOwner) && <button type="button" className="min-h-tap px-2 text-danger" onClick={async () => { if (await confirmDialog({ title: 'Remove this message?', confirmLabel: 'Remove', destructive: true })) onAct(m.id, { action: 'delete' }) }}>Remove</button>}
        </div>
      )}
      </>)}
    </li>
  )
}

/** After a "To customer" message: why the email did not go (the portal still shows it when their portal is on). */
function emailNotSentNote(state: string, portal: boolean): string {
  const why = state === 'off' ? 'automatic customer emails are off' : state === 'skipped' ? 'their address is opted out or blocked' : state === 'queued' ? 'it is waiting to send' : "it couldn't be sent"
  return portal ? `Saved in their portal, but no email went out: ${why}.` : `Saved in the thread, but no email went out: ${why}.`
}

function Composer({ dealId, data, startSurface, replyTo, onClearReply, onSent, prefill, onTask }: { dealId: string; data: Payload; startSurface: ThreadSurface; replyTo: ThreadMessage | null; onClearReply: () => void; onSent: () => void; prefill?: { customerBody: string }; onTask: ((source: NoteSource, prefill: TaskPrefill) => void) | null }) {
  const rw = useRoofingWord()
  // A prefilled customer draft starts on "To customer" only when this person may write to the customer; otherwise it is not used.
  const prefillOk = !!prefill && data.writable.includes('customer')
  const [body, setBody] = useState(prefillOk ? (prefill as { customerBody: string }).customerBody : '')
  const startAudience = startAudienceFor(data, startSurface)
  const [audience, setAudience] = useState<Audience>(prefillOk ? 'customer' : startAudience)
  const touched = useRef(prefillOk) // the person picked an audience or typed: the starting default never moves it again
  const [priority, setPriority] = useState<'fyi' | 'needs_reply' | 'urgent'>('fyi')
  const [allowSetters, setAllowSetters] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [people, setPeople] = useState<{ id: string; full_name: string }[]>([])
  const [picked, setPicked] = useState<string[]>([])
  // Private notes: who else may read it (owners and you always can).
  const [everyone, setEveryone] = useState<{ id: string; full_name: string }[]>([])
  const [readers, setReaders] = useState<string[]>([])
  const clientId = useRef<string>(crypto.randomUUID())
  // "To customer" can go by email (default) or by text — picked on purpose, never inferred. Never chosen for the sender: Text is only ever an explicit pick.
  const [byText, setByText] = useState(false)

  const replyStarted = useRef(false) // the composer auto-started as "To customer" for a reply: the section-follow default must not undo it
  const hadReply = useRef(false)
  const textAuto = useRef(false) // Text was pre-selected for a reply to an inbound text
  useSidePanelDirty(body.trim() !== '')
  useEffect(() => { if (!touched.current && !body && !replyStarted.current && data.writable.includes(startAudience)) setAudience(startAudience) }, [startAudience]) // eslint-disable-line react-hooks/exhaustive-deps -- only the starting default of an untouched, empty composer; never on a poll, a keystroke or a scroll
  // Replying to the customer's own message (or to one sent to them) starts as "To customer" when this person may write it AND the composer is
  // untouched and empty (a draft already typed, or an audience already picked, is never flipped). The reply ending (sent or cancelled)
  // puts the composer back on its starting audience, never staying on "To customer".
  useEffect(() => {
    if (replyTo) hadReply.current = true
    const start = composerReplyStart(replyTo, data.writable, data.hasCustomer !== false, !touched.current && !body)
    if (start === 'customer') { setAudience('customer'); replyStarted.current = true; return }
    // The reply ended (sent or cancelled): back to the starting audience however "To customer" was chosen (auto-start, the banner button or the dropdown).
    if (!replyTo && hadReply.current) {
      hadReply.current = false
      replyStarted.current = false
      textAuto.current = false
      setAudience((a) => audienceAfterCustomerSend(a, startAudience, data.writable))
      setByText(false)
    }
  }, [replyTo?.id]) // eslint-disable-line react-hooks/exhaustive-deps -- only when the reply target changes
  const locked = !!replyTo?.audience && replyTo.audience !== 'customer' && !isCustomerThreadMessage(replyTo) // a reply keeps its thread's audience, except a conversation with the customer: that offers customer or team
  const effective = locked && replyTo?.audience && data.writable.includes(replyTo.audience) ? replyTo.audience : audience
  useEffect(() => {
    fetch(`/api/threads/${dealId}/mentionable?audience=${effective}${effective === 'private' ? `&visible=${(replyTo?.audience === 'private' ? replyTo.visible_user_ids : readers).join(',')}` : ''}`).then((r) => (r.ok ? r.json() : { users: [] })).then((j) => setPeople(j.users ?? [])).catch(() => setPeople([]))
  }, [dealId, effective, readers, replyTo])
  // A reply to a private note keeps that note's readers (the server copies them), so the picker only shows for a new private note.
  const choosingReaders = effective === 'private' && replyTo?.audience !== 'private'
  useEffect(() => {
    if (!choosingReaders || everyone.length) return
    fetch(`/api/threads/${dealId}/mentionable?pick=1`).then((r) => (r.ok ? r.json() : { users: [] })).then((j) => setEveryone(j.users ?? [])).catch(() => setEveryone([]))
  }, [dealId, choosingReaders, everyone.length])

  const toCustomer = effective === 'customer'
  // The customer has written through their portal / by text on this deal (or you are answering them): make the audience impossible to miss.
  const customerWrote = isCustomerThreadMessage(replyTo) || [...data.messages, ...data.pinned].some((m) => m.via === 'portal' || m.via === 'sms')
  const canToCustomer = data.writable.includes('customer')
  const [sentNote, setSentNote] = useState<string | null>(null)
  const { data: textData, record: recordTextConsent } = useTextStatus(dealId, !!data.texting && toCustomer)
  const textReady = textData?.status?.state === 'ready'
  const sendingText = toCustomer && byText && !!data.texting
  // A reply to an inbound text goes back by text when texting is ready for this customer; otherwise it stays on Email and the notice says what happens.
  useEffect(() => {
    if (replyTo?.via === 'sms' && replyStarted.current && toCustomer && textReady && !byText && !textAuto.current) { textAuto.current = true; setByText(true) }
  }, [replyTo?.id, replyTo?.via, toCustomer, textReady]) // eslint-disable-line react-hooks/exhaustive-deps -- once per reply, when the text status is known
  const atMatch = AT_TAIL.exec(body)
  const suggestions = atMatch ? people.filter((p) => p.full_name.toLowerCase().includes(atMatch[1].trim().toLowerCase())).slice(0, 5) : []
  const pricing = looksLikePricing(body) && data.canAllowSetters

  /** Post what is typed. The composer is left as it is: `sent` clears it (so a task that fails to save loses nothing). */
  async function post(task?: Record<string, unknown>): Promise<{ id: string; emailed?: string } | { error: string }> {
    try {
      const res = await fetch(`/api/threads/${dealId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body, audience: effective, ...(choosingReaders ? { visibleUserIds: readers } : {}), ...(sendingText ? { channel: 'sms' } : {}), replyToId: replyTo?.id ?? null, selectedMentionIds: picked, priority: priority === 'fyi' ? null : priority, allowSetters, clientId: clientId.current, surface: 'other', ...(task ? { task } : {}) }),
      })
      const out = await res.json().catch(() => ({})) as { error?: string; emailed?: string; message?: { id: string } }
      if (!res.ok) return { error: out.error || 'Not sent — tap to retry' }
      return { id: out.message?.id ?? '', emailed: out.emailed }
    } catch (e) {
      return { error: e instanceof Error ? e.message : 'Not sent — tap to retry' }
    }
  }

  function sent(emailed?: string) {
    // "To customer" by email: say plainly when the email did not go (the message itself is saved either way).
    setSentNote(effective === 'customer' && !sendingText && emailed && emailed !== 'sent' ? emailNotSentNote(emailed, !!data.customerPortal) : null)
    touched.current = false
    // After any send to the customer the composer goes back to its starting audience (never stays on "To customer" for the next note).
    replyStarted.current = false; textAuto.current = false
    setAudience((a) => audienceAfterCustomerSend(a, startAudience, data.writable)); setByText(false)
    setBody(''); setPicked([]); setReaders([]); setPriority('fyi'); setAllowSetters(false); onClearReply()
    clientId.current = crypto.randomUUID()
    onSent()
  }

  const confirmUrgent = async () => priority !== 'urgent' || confirmDialog({ title: 'Send as urgent?', description: 'This will buzz the people mentioned, even in quiet hours.', confirmLabel: 'Send urgent' })

  async function send() {
    if (!body.trim() || busy) return
    if (!(await confirmUrgent())) return
    setBusy(true)
    setErr(null)
    const out = await post()
    if ('error' in out) setErr(out.error)
    else sent(out.emailed)
    setBusy(false)
  }

  /** The note AND a task from it, on the task sheet's Save. The task goes to the first person @mentioned, else me. */
  function startTask() {
    if (!body.trim() || busy || !onTask) return
    let posted: { id: string } | null = null
    const assigneeId = people.find((p) => body.includes(`@${p.full_name}`) && p.id !== data.viewerId)?.id
    const done = () => { if (posted) sent(); posted = null }
    onTask(
      {
        sends: true,
        prepare: async (task) => {
          if (posted) return posted
          if (!(await confirmUrgent())) return { error: 'Not sent' }
          const out = await post(task)
          if (!('error' in out)) posted = { id: out.id }
          return out
        },
        onSaved: done,
        // Closed after the note went out but the task did not: clear it, so it is not sent twice.
        onClose: done,
      },
      { body, assigneeId }
    )
  }

  return (
    <div className="shrink-0 border-t border-surface-line p-3">
      {replyTo && <p className="mb-1 text-ui-sm text-ink" data-testid="replying-to">{isCustomerThreadMessage(replyTo) ? customerReplyLine(effective === 'customer', { portal: !!data.customerPortal, email: !!data.customerEmail, byText: sendingText }) : <>Replying to {replyTo.author_name}</>} <button type="button" onClick={() => { setSentNote(null); onClearReply() }} className="min-h-tap px-2 underline">Cancel</button></p>}
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="aud">Audience</label>
        <select id="aud" value={effective} disabled={locked} onChange={(e) => { touched.current = true; setAudience(e.target.value as Audience) }} className="min-h-tap min-w-0 max-w-full rounded-ui border border-surface-line bg-surface px-2 text-ui-base text-ink">
          {data.writable.map((a) => <option key={a} value={a}>{a === 'customer' ? 'To customer (they will see it)' : a === 'team' && canToCustomer ? 'Team (not the customer)' : AUDIENCE_LABEL[a]}</option>)}
        </select>
        <select aria-label="Priority" value={priority} onChange={(e) => setPriority(e.target.value as typeof priority)} className="min-h-tap rounded-ui border border-surface-line bg-surface px-2 text-ui-base text-ink">
          <option value="fyi">FYI</option>
          <option value="needs_reply">Needs reply</option>
          <option value="urgent">Urgent !</option>
        </select>
        <span className="text-ui-sm text-ink-muted">{effective === 'production' ? rw('Ops, owners and the closer. Never setters.', AUDIENCE_HINT.production) : AUDIENCE_HINT[effective]}</span>
      </div>
      {toCustomer && data.texting && (
        <div className="mb-2 flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Send by">
          <span className="text-ui-sm font-semibold text-ink">Send by</span>
          {[false, true].map((t) => (
            <button
              key={String(t)}
              type="button"
              role="radio"
              aria-checked={byText === t}
              onClick={() => setByText(t)}
              className={`min-h-tap rounded-full border px-4 text-ui-base font-medium ${byText === t ? 'border-ink bg-ink text-white' : 'border-surface-line bg-surface text-ink'}`}
            >
              {t ? 'Text' : 'Email'}
            </button>
          ))}
        </div>
      )}
      {sendingText && textData?.status?.state === 'blocked' && <div className="mb-2"><TextBlockedNotice status={textData.status} onRecord={recordTextConsent} /></div>}
      {toCustomer && !sendingText && <p className="mb-2 rounded-ui bg-amber-50 p-2 text-ui-sm font-semibold text-ink" data-testid="audience-notice">{customerNotice({ portal: !!data.customerPortal, email: !!data.customerEmail })}</p>}
      {!toCustomer && customerWrote && effective !== 'private' && (
        <p className="mb-2 rounded-ui border border-surface-line bg-surface p-2 text-ui-sm font-semibold text-ink" data-testid="audience-notice">
          {INTERNAL_NOTICE}{' '}
          {canToCustomer && <button type="button" className="min-h-tap px-2 font-semibold text-ink underline" onClick={() => { touched.current = true; setAudience('customer') }}>Send to the customer instead</button>}
        </p>
      )}
      {sentNote && <p role="status" className="mb-2 rounded-ui bg-amber-50 p-2 text-ui-sm font-semibold text-ink">{sentNote}</p>}
      {sendingText && textReady && <p className="mb-2 rounded-ui bg-amber-50 p-2 text-ui-sm font-semibold text-ink">Texts {textData?.status?.state === 'ready' ? textData.status.masked : 'the customer'} from your company number ({body.length}/{STAFF_TEXT_MAX}). They can read it in their account too. Nothing internal, please.</p>}
      {choosingReaders && (
        <fieldset className="mb-2 rounded-ui border border-surface-line p-2">
          <legend className="px-1 text-ui-sm font-semibold text-ink">Who else can read it</legend>
          <p className="mb-1 text-ui-sm text-ink">Only you, owners and the people you check. Not the customer, not the crew.</p>
          {everyone.length === 0 ? <p className="text-ui-sm text-ink">Loading people…</p> : (
            <ul className="max-h-40 overflow-y-auto">
              {everyone.map((p) => (
                <li key={p.id}>
                  <label className="flex min-h-tap items-center gap-2 text-ui-base text-ink">
                    <input type="checkbox" className="h-5 w-5" checked={readers.includes(p.id)} onChange={(e) => setReaders(e.target.checked ? [...readers, p.id] : readers.filter((x) => x !== p.id))} />
                    {p.full_name}
                  </label>
                </li>
              ))}
            </ul>
          )}
        </fieldset>
      )}
      {effective === 'crew' && <p className="mb-2 rounded-ui bg-amber-50 p-2 text-ui-sm font-semibold text-ink">👷 Crew will see this on their link. No prices.</p>}
      {pricing && (
        <p className="mb-2 rounded-ui bg-amber-50 p-2 text-ui-sm text-ink">
          {rw('Looks like pricing. Setters won\'t see this.', 'Looks like pricing. Field reps won\'t see this.')} {' '}
          <label className="inline-flex min-h-tap items-center gap-2 font-semibold"><input type="checkbox" checked={allowSetters} onChange={(e) => setAllowSetters(e.target.checked)} /> {rw('Let setters see it', 'Let field reps see it')}</label>
        </p>
      )}
      <textarea
        value={body}
        onChange={(e) => { if (e.target.value) touched.current = true; setSentNote(null); setBody(e.target.value) }}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send() }}
        rows={3}
        placeholder="Write a note. @ to mention someone."
        aria-label="Message"
        className="w-full rounded-ui border border-surface-line p-2 text-ui-base text-ink"
      />
      {suggestions.length > 0 && (
        <ul className="mt-1 rounded-ui border border-surface-line bg-surface">
          {suggestions.map((p) => (
            <li key={p.id}>
              <button type="button" className="min-h-tap w-full px-3 text-left text-ui-base text-ink" onClick={() => { setBody(body.replace(AT_TAIL, `@${p.full_name} `)); setPicked([...picked, p.id]) }}>
                {p.full_name}
              </button>
            </li>
          ))}
        </ul>
      )}
      {err && <p role="alert" className="mt-1 text-ui-sm text-danger">{err}</p>}
      <div className="mt-2 flex gap-2">
        {/* Internal notes only: a message to the customer is sent on purpose, with Send. */}
        {onTask && !toCustomer && (
          <button type="button" onClick={startTask} disabled={busy || !body.trim()} className="min-h-tap shrink-0 rounded-ui border border-ink bg-surface px-4 text-ui-sm font-semibold text-ink disabled:border-gray-400 disabled:bg-gray-200 disabled:text-ink">
            + Task
          </button>
        )}
        <button type="button" onClick={send} disabled={busy || !body.trim() || (sendingText && !textReady) || (sendingText && body.length > STAFF_TEXT_MAX)} className="min-h-tap w-full rounded-ui bg-brand-700 px-4 text-ui-sm font-semibold text-white disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400">
          {busy ? 'Sending…' : sendingText ? 'Send text' : 'Send'}
        </button>
      </div>
    </div>
  )
}
