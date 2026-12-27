'use client'

import { useEffect, useState } from 'react'

import { Button, Card, Input, Select } from '@/components/ui'
import { CHECKLIST_KIND_LABELS, type ChecklistKind, type TemplateItem } from '@/lib/job-checklist'

type Loaded = { ready: boolean; trades: Array<{ slug: string; label: string }>; templates: Record<string, TemplateItem[]> }

/**
 * Settings → Jobs & plans → "Job checklists": one checklist per type of work. A job starts from the checklists of its types of work;
 * the office can add items on one job; the crew ticks them on the crew day page and can't mark the job done until all are ticked.
 * Owners and admins (/api/admin/job-checklists). Hidden until the database update is in, and when service plans are off.
 */
export default function JobChecklistTemplatesCard() {
  const [data, setData] = useState<Loaded | null>(null)
  const [drafts, setDrafts] = useState<Record<string, TemplateItem[]>>({})
  const [msg, setMsg] = useState<Record<string, string | null>>({})
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => {
    void fetch('/api/admin/job-checklists', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<Loaded>) : null))
      .catch(() => null)
      .then((d) => {
        if (!d) return
        setData(d)
        setDrafts(d.templates ?? {})
      })
  }, [])
  if (!data || !data.ready) return null

  const setItems = (slug: string, items: TemplateItem[]) => setDrafts((d) => ({ ...d, [slug]: items }))

  return (
    <Card className="flex flex-col gap-4 p-4 text-ink" data-testid="job-checklist-templates">
      <h2 className="text-lg font-bold text-ink">Job checklists</h2>
      <p className="text-base text-ink">One checklist per type of work. A new job starts from the checklist of its type of work, and you can add items on one job. The crew checks them off on their phone and can’t mark the job done until every item is checked off. A photo item needs its photo; a super sign-off item is signed on the crew’s phone.</p>
      {data.trades.map((t) => {
        const items = drafts[t.slug] ?? []
        return (
          <section key={t.slug} className="flex flex-col gap-2 border-t border-surface-line pt-3">
            <h3 className="text-base font-bold text-ink">{t.label}</h3>
            {items.length === 0 ? <p className="text-base text-ink">No checklist.</p> : null}
            <ul className="flex flex-col gap-2">
              {items.map((it, i) => (
                <li key={i} className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <Input aria-label={`${t.label} item ${i + 1}`} className="flex-1" maxLength={60} value={it.label} onChange={(e) => setItems(t.slug, items.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
                  <Select aria-label={`${t.label} item ${i + 1} kind`} value={it.kind} onChange={(e) => setItems(t.slug, items.map((x, j) => (j === i ? { ...x, kind: e.target.value as ChecklistKind } : x)))}>
                    {(Object.keys(CHECKLIST_KIND_LABELS) as ChecklistKind[]).map((k) => (
                      <option key={k} value={k}>
                        {CHECKLIST_KIND_LABELS[k]}
                      </option>
                    ))}
                  </Select>
                  <Button variant="secondary" size="sm" onClick={() => setItems(t.slug, items.filter((_, j) => j !== i))}>
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => setItems(t.slug, [...items, { label: '', kind: 'tick' }])}>
                + Add item
              </Button>
              <Button
                size="sm"
                loading={busy === t.slug}
                onClick={async () => {
                  setBusy(t.slug)
                  setMsg((m) => ({ ...m, [t.slug]: null }))
                  const res = await fetch('/api/admin/job-checklists', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trade: t.slug, items: items.filter((x) => x.label.trim()) }) }).catch(() => null)
                  const out = (res ? await res.json().catch(() => ({})) : {}) as Partial<Loaded> & { error?: string }
                  setBusy(null)
                  if (!res || !res.ok) return setMsg((m) => ({ ...m, [t.slug]: out.error || 'Couldn’t save' }))
                  setItems(t.slug, out.templates?.[t.slug] ?? [])
                  setMsg((m) => ({ ...m, [t.slug]: 'Saved' }))
                }}
              >
                Save
              </Button>
              {msg[t.slug] ? <p className="text-base font-semibold text-ink" role="status">{msg[t.slug]}</p> : null}
            </div>
          </section>
        )
      })}
    </Card>
  )
}
