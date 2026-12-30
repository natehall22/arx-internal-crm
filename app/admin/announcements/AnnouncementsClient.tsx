'use client'

import { useLeaveForm } from '@/components/ui/confirm-dialog'
import { useCallback, useEffect, useState } from 'react'
import SettingsShell from '@/components/admin/SettingsShell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { EmptyState, LoadFailed } from '@/components/ui/empty-state'
import { Input, Textarea } from '@/components/ui/field'
import { ListCard, ListRow } from '@/components/ui/list'

import { DEFAULT_WINDOW_DAYS, MAX_LINES_PER_GROUP, ROLE_GROUPS, ROLE_GROUP_LABELS, type AnnouncementBody, type RoleGroup } from '@/lib/announcements'

type Person = { name: string | null; at?: string }
type Announcement = {
  id?: string
  slug: string
  title: string
  body: AnnouncementBody
  link_url: string
  starts_at: string
  ends_at: string
  active: boolean
  dismissed?: Person[]
  not_dismissed?: Person[]
}

const fieldLabel = 'flex flex-col gap-1.5 text-ui-sm font-semibold text-ink'
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const toLocalInput = (iso: string) => {
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

function blank(): Announcement {
  const start = new Date()
  const end = new Date(start.getTime() + DEFAULT_WINDOW_DAYS * 86400000)
  const slug = `whats-new-${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}`
  return { slug, title: "What's new", body: {}, link_url: '/whats-new', starts_at: start.toISOString(), ends_at: end.toISOString(), active: true }
}

export default function AnnouncementsClient() {
  const [items, setItems] = useState<Announcement[]>([])
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const [draft, setDraft] = useState<Announcement | null>(null)
  const [text, setText] = useState<Record<RoleGroup, string>>({ owner: '', ops: '', closer: '', setter: '' })
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/announcements').catch(() => null)
    const json = res ? await res.json().catch(() => null) : null
    setFailed(!res?.ok || !json)
    if (res?.ok && json) setItems(json.announcements)
    setLoaded(true)
  }, [])
  useEffect(() => { void load() }, [load])

  const open = (a: Announcement) => {
    setDraft({ ...a })
    setText({
      owner: (a.body.owner ?? []).join('\n'), ops: (a.body.ops ?? []).join('\n'),
      closer: (a.body.closer ?? []).join('\n'), setter: (a.body.setter ?? []).join('\n'),
    })
    setError(null)
  }

  const form = useLeaveForm(draft !== null, saving, () => setDraft(null))
  const save = async () => {
    if (!draft) return
    setSaving(true)
    setError(null)
    const body: AnnouncementBody = {}
    for (const g of ROLE_GROUPS) {
      const lines = text[g].split('\n').map((l) => l.trim()).filter(Boolean)
      if (lines.length) body[g] = lines
    }
    const res = await fetch('/api/admin/announcements', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...draft, body }),
    })
    const json = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) return setError(json.error || 'Could not save')
    setDraft(null)
    setMessage('Saved.')
    await load()
  }

  const add = <Button onClick={() => open(blank())}>New announcement</Button>

  return (
    <SettingsShell
      title="Announcements"
      subtitle={`The "What's new" banner. Each role gets its own short copy, at most ${MAX_LINES_PER_GROUP} lines, shown between the start and end dates.`}
      primary={items.length > 0 ? add : undefined}
    >
      {message && <Card role="status" className="p-4 text-ui-sm">{message}</Card>}
      {!loaded ? (
        <p className="text-ui-base text-ink">Loading…</p>
      ) : failed ? (
        <LoadFailed what="announcements" onRetry={() => { setLoaded(false); void load() }} />
      ) : items.length === 0 ? (
        <EmptyState title="No announcements yet" body="Write one and your team sees it at the top of their pages." action={add} />
      ) : (
        <ListCard>
          {items.map((a) => (
            <ListRow
              key={a.id}
              title={a.title}
              value={<Badge tone={a.active ? 'success' : 'neutral'}>{a.active ? 'Active' : 'Off'}</Badge>}
              actions={<Button variant="secondary" size="sm" onClick={() => open(a)}>Edit</Button>}
            >
              <span>{day(a.starts_at)} to {day(a.ends_at)}</span>
              <span>Closed by {a.dismissed?.length ?? 0} · not yet closed by {a.not_dismissed?.length ?? 0}</span>
              <details>
                <summary className="flex min-h-tap cursor-pointer items-center font-semibold">Who has and hasn&apos;t closed it</summary>
                <p className="font-semibold">Closed</p>
                <ul>{(a.dismissed ?? []).map((p, i) => <li key={i}>{p.name ?? 'Unnamed'} · {p.at ? day(p.at) : ''}</li>)}{(a.dismissed ?? []).length === 0 && <li>Nobody yet</li>}</ul>
                <p className="mt-3 font-semibold">Not closed yet</p>
                <ul>{(a.not_dismissed ?? []).map((p, i) => <li key={i}>{p.name ?? 'Unnamed'}</li>)}{(a.not_dismissed ?? []).length === 0 && <li>Everyone has closed it</li>}</ul>
              </details>
            </ListRow>
          ))}
        </ListCard>
      )}

      {draft && (
        <Dialog open onOpenChange={(o) => { if (!o) void form.leave() }}>
          <DialogContent title={draft.id ? 'Edit announcement' : 'New announcement'} showClose className="sm:max-w-2xl" onChange={form.touch} onInteractOutside={(e) => e.preventDefault()}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className={fieldLabel}>Title
                <Input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
              </label>
              <label className={fieldLabel}>Short name (slug)
                <Input value={draft.slug} disabled={!!draft.id} onChange={(e) => setDraft({ ...draft, slug: e.target.value })} autoCapitalize="none" />
              </label>
              <label className={fieldLabel}>Starts
                <Input type="datetime-local" value={toLocalInput(draft.starts_at)} onChange={(e) => e.target.value && setDraft({ ...draft, starts_at: new Date(e.target.value).toISOString() })} />
              </label>
              <label className={fieldLabel}>Stops
                <Input type="datetime-local" value={toLocalInput(draft.ends_at)} onChange={(e) => e.target.value && setDraft({ ...draft, ends_at: new Date(e.target.value).toISOString() })} />
              </label>
              {ROLE_GROUPS.map((g) => (
                <label key={g} className={fieldLabel}>{ROLE_GROUP_LABELS[g]}: one line per row, up to {MAX_LINES_PER_GROUP}
                  <Textarea rows={3} value={text[g]} onChange={(e) => setText({ ...text, [g]: e.target.value })} />
                </label>
              ))}
              <label className="flex min-h-tap items-center gap-3 text-ui-sm font-semibold text-ink">
                <Checkbox checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} />
                Show it
              </label>
            </div>
            {error && <p role="alert" className="text-ui-base font-semibold text-danger">{error}</p>}
            <DialogFooter>
              <Button variant="secondary" disabled={saving} onClick={() => setDraft(null)}>Cancel</Button>
              <Button disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save'}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </SettingsShell>
  )
}
