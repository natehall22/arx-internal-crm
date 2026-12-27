'use client'

/**
 * The job panel's Checklist tab (lib/job-checklist.ts): the same list the crew sees on their phone, with who ticked each item and when
 * (company time zone, worked out on the server), the super's sign-off, and "+ Add item" for this job. Reads and writes
 * GET/POST /api/ops/jobs/[id]/checklist (job board to read, jobs:edit to change; every change is a History line). Never a price.
 */
import * as React from 'react'

import { Badge, Button, Checkbox, Input, Select } from '@/components/ui'
import { CHECKLIST_KIND_LABELS, checklistProgress, type ChecklistKind, type ChecklistRow } from '@/lib/job-checklist'

type Row = ChecklistRow & { atText: string | null; signedText: string | null }
type Loaded = { ready: false } | { ready: true; items: Row[]; canEdit: boolean }

export default function JobChecklistTab({ jobId }: { jobId: string }) {
  const [data, setData] = React.useState<Loaded | null | undefined>(undefined)
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState<string | null>(null)
  const [label, setLabel] = React.useState('')
  const [kind, setKind] = React.useState<ChecklistKind>('tick')

  React.useEffect(() => {
    let live = true
    void fetch(`/api/ops/jobs/${jobId}/checklist`, { cache: 'no-store' })
      .then(async (r) => (r.ok ? ((await r.json()) as Loaded) : null))
      .catch(() => null)
      .then((d) => live && setData(d))
    return () => {
      live = false
    }
  }, [jobId])

  async function send(key: string, body: Record<string, unknown>): Promise<boolean> {
    if (busy) return false
    setBusy(key)
    setError(null)
    const res = await fetch(`/api/ops/jobs/${jobId}/checklist`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
    const out = (res ? await res.json().catch(() => ({})) : {}) as { items?: Row[]; error?: string }
    setBusy(null)
    if (!res || !res.ok || !out.items) {
      setError(out.error || 'Couldn’t save. Try again.')
      return false
    }
    setData((d) => (d && d.ready ? { ...d, items: out.items! } : d))
    return true
  }

  if (data === undefined) return <p className="text-ink">Loading…</p>
  if (data === null) return <p className="text-ink">Could not load the checklist.</p>
  if (!data.ready) return <p className="text-ink">Checklists turn on once the database update for them is applied.</p>
  const { done, total } = checklistProgress(data.items)

  return (
    <div className="flex flex-col gap-3 text-ink" data-testid="job-checklist-tab">
      <p className="font-semibold">{total === 0 ? 'No checklist for this job yet.' : `${done} of ${total} done`}</p>
      {total > 0 && done < total ? <p>The crew can’t mark this job done until every item is checked off.</p> : null}
      <ul className="divide-y divide-surface-line">
        {data.items.map((c) => {
          const k = c.kind ?? 'tick'
          const photoMissing = k === 'photo' && !c.done && !c.hasPhoto
          const locked = !data.canEdit || (k === 'signoff' && !c.done) || photoMissing
          return (
            <li key={c.label} className="flex min-h-[44px] items-start gap-3 py-2">
              <Checkbox
                className="mt-1"
                checked={c.done}
                disabled={locked || busy !== null}
                aria-label={c.label}
                onChange={(e) => void send(c.label, { action: 'tick', label: c.label, done: e.target.checked })}
              />
              <div className="min-w-0 flex-1">
                <p className="break-words font-semibold">
                  {c.label}
                  {k !== 'tick' ? <Badge className="ml-2">{CHECKLIST_KIND_LABELS[k]}</Badge> : null}
                </p>
                {c.signoff ? <p>{`Signed by ${c.signoff.name} · ${c.signedText ?? ''}`}</p> : c.done && c.by ? <p>{`${c.by} · ${c.atText ?? ''}`}</p> : null}
                {photoMissing ? <p>Needs a photo from the crew.</p> : null}
                {k === 'signoff' && !c.done ? <p>The builder’s super signs on the crew’s phone.</p> : null}
              </div>
            </li>
          )
        })}
      </ul>
      {error ? (
        <p role="alert" className="font-semibold text-red-800">
          {error}
        </p>
      ) : null}
      {data.canEdit ? (
        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-end"
          onSubmit={async (e) => {
            e.preventDefault()
            if (!label.trim()) return setError('Type the item first')
            if (await send('add', { action: 'add', label, kind })) setLabel('')
          }}
        >
          <label className="flex flex-1 flex-col gap-1 font-semibold">
            Add an item for this job
            <Input value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} placeholder="Ditch cleaned out" />
          </label>
          <label className="flex flex-col gap-1 font-semibold">
            Kind
            <Select value={kind} onChange={(e) => setKind(e.target.value as ChecklistKind)}>
              {(Object.keys(CHECKLIST_KIND_LABELS) as ChecklistKind[]).map((k2) => (
                <option key={k2} value={k2}>
                  {CHECKLIST_KIND_LABELS[k2]}
                </option>
              ))}
            </Select>
          </label>
          <Button type="submit" loading={busy === 'add'}>
            Add
          </Button>
        </form>
      ) : null}
    </div>
  )
}
