'use client'

import * as React from 'react'

import ConfigListEditor from '@/components/admin/ConfigListEditor'
import { Button, Card, CardContent, Tabs, TabsContent, TabsList, TabsTrigger, toast } from '@/components/ui'
import { forgetOrgCategories } from '@/hooks/useOrgCategories'
import { CATEGORY_LABEL_MAX, type Category } from '@/lib/categories'
import { TRADE_LABEL_MAX, type OrgTrade } from '@/lib/org-trades'
import type { WorkBoardTargets } from '@/lib/ops-groups'

type TradesResponse = { trades?: OrgTrade[]; editable?: boolean; error?: string }

/** Trades: the crews a job can need. Saved through /api/admin/job-setup/trades (the one writer). */
function TradesTab() {
  const [trades, setTrades] = React.useState<OrgTrade[] | null>(null)
  const [editable, setEditable] = React.useState(false)
  const [loadError, setLoadError] = React.useState<string | null>(null)

  React.useEffect(() => {
    let cancelled = false
    fetch('/api/admin/job-setup/trades', { cache: 'no-store' })
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as TradesResponse
        if (cancelled) return
        if (!res.ok || !Array.isArray(data.trades)) return setLoadError(data.error || 'Could not load trades')
        setTrades(data.trades)
        setEditable(data.editable === true)
      })
      .catch(() => !cancelled && setLoadError('Could not load trades'))
    return () => {
      cancelled = true
    }
  }, [])

  async function save(body: Record<string, unknown>, done: string): Promise<boolean> {
    const res = await fetch('/api/admin/job-setup/trades', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const data = (await res.json().catch(() => ({}))) as TradesResponse
    if (!res.ok || !Array.isArray(data.trades)) {
      toast.error(data.error || 'Could not save')
      return false
    }
    setTrades(data.trades)
    toast.success(done)
    return true
  }

  if (loadError) return <p className="text-ui-base text-danger">{loadError}</p>
  if (!trades) return <p className="text-ui-base text-ink">Loading…</p>

  const label = (slug: string) => trades.find((t) => t.slug === slug)?.label ?? slug
  return (
    <div className="flex flex-col gap-3">
      <p className="text-ui-base text-ink">
        The crews a job can need. Each job gets one crew row per trade, with its own sub, date and photo link.
      </p>
      {!editable ? (
        <p role="status" className="rounded-ui border border-surface-line bg-surface-subtle px-3 py-2 text-ui-sm text-ink">
          This is the standard list. Editing turns on once the database update for this page is applied.
        </p>
      ) : null}
      <ConfigListEditor
        noun="trade"
        readOnly={!editable}
        maxLabelLength={TRADE_LABEL_MAX}
        items={trades.map((t) => ({ key: t.slug, label: t.label, active: t.active }))}
        hint="The first trade that is on is the crew a job starts with when its type is mixed or unknown. Turning a trade off hides it from new jobs; jobs that already have it keep it."
        onAdd={(name) => save({ action: 'add', label: name }, `${name} added`)}
        onRename={(slug, name) => save({ action: 'rename', slug, label: name }, `Renamed to ${name}`)}
        onReorder={(order) => save({ action: 'reorder', order }, 'Order saved')}
        onSetActive={(slug, active) => save({ action: 'setActive', slug, active }, `${label(slug)} turned ${active ? 'on' : 'off'}`)}
      />
    </div>
  )
}

/** Categories: how the company groups its work (Residential / Commercial / New build + its own). Saved through /api/categories (the one writer). */
function CategoriesTab() {
  const [categories, setCategories] = React.useState<Category[] | null>(null)
  const [loadError, setLoadError] = React.useState<string | null>(null)

  React.useEffect(() => {
    let cancelled = false
    fetch('/api/categories', { cache: 'no-store' })
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as { categories?: Category[]; error?: string }
        if (cancelled) return
        if (!res.ok || !Array.isArray(data.categories)) return setLoadError(data.error || 'Could not load categories')
        setCategories(data.categories)
      })
      .catch(() => !cancelled && setLoadError('Could not load categories'))
    return () => {
      cancelled = true
    }
  }, [])

  async function save(body: Record<string, unknown>, done: string): Promise<boolean> {
    const res = await fetch('/api/categories', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const data = (await res.json().catch(() => ({}))) as { categories?: Category[]; error?: string }
    if (!res.ok || !Array.isArray(data.categories)) {
      toast.error(data.error || 'Could not save')
      return false
    }
    forgetOrgCategories()
    setCategories(data.categories)
    toast.success(done)
    return true
  }

  if (loadError) return <p className="text-ui-base text-danger">{loadError}</p>
  if (!categories) return <p className="text-ui-base text-ink">Loading…</p>

  const label = (slug: string) => categories.find((c) => c.slug === slug)?.label ?? slug
  return (
    <div className="flex flex-col gap-3">
      <p className="text-ui-base text-ink">
        How you group your work. Each customer can have a category, and one job can use a different one. It shows in reports and as a filter on the Customers and Jobs lists.
      </p>
      <ConfigListEditor
        noun="category"
        minActive={0}
        maxLabelLength={CATEGORY_LABEL_MAX}
        items={categories.map((c) => ({ key: c.slug, label: c.label, active: c.active }))}
        hint="Renaming changes the name everywhere, reports included. Turning a category off hides it from new choices; customers and jobs that already have it keep it."
        onAdd={(name) => save({ action: 'add', label: name }, `${name} added`)}
        onRename={(slug, name) => save({ action: 'rename', slug, label: name }, `Renamed to ${name}`)}
        onReorder={(order) => save({ action: 'reorder', order }, 'Order saved')}
        onSetActive={(slug, active) => save({ action: 'setActive', slug, active }, `${label(slug)} turned ${active ? 'on' : 'off'}`)}
      />
    </div>
  )
}

type WorkBoardResponse = { targets?: WorkBoardTargets; defaults?: WorkBoardTargets; defaultOwnerId?: string | null; defaultOwnerProblem?: string | null; candidates?: Array<{ id: string; name: string }>; error?: string }

const STUCK_ROWS: Array<{ key: keyof WorkBoardTargets; label: string }> = [
  { key: 'to_schedule', label: 'Sold / To schedule' },
  { key: 'in_progress', label: 'In progress' },
  { key: 'to_collect', label: 'To collect' },
]

/** Work board: how many days before a job in a stage counts as stuck, and who owns a job nobody picked an owner for. */
function WorkBoardTab() {
  const [data, setData] = React.useState<WorkBoardResponse | null>(null)
  const [days, setDays] = React.useState<Record<string, string>>({})
  const [owner, setOwner] = React.useState('')
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => {
    let cancelled = false
    fetch('/api/admin/work-board', { cache: 'no-store' })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as WorkBoardResponse
        if (cancelled) return
        if (!res.ok || !body.targets) return setLoadError(body.error || 'Could not load')
        setData(body)
        setDays(Object.fromEntries(STUCK_ROWS.map((r) => [r.key, String(body.targets![r.key])])))
        setOwner(body.defaultOwnerId ?? '')
      })
      .catch(() => !cancelled && setLoadError('Could not load'))
    return () => {
      cancelled = true
    }
  }, [])

  async function save() {
    if (saving) return
    const targets: Record<string, number> = {}
    for (const r of STUCK_ROWS) {
      const n = Number(days[r.key])
      if (!Number.isInteger(n) || n < 1 || n > 365) return toast.error(`${r.label}: enter a whole number of days from 1 to 365`)
      targets[r.key] = n
    }
    setSaving(true)
    const res = await fetch('/api/admin/work-board', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targets, defaultOwnerId: owner || null }) })
    const body = (await res.json().catch(() => ({}))) as WorkBoardResponse
    setSaving(false)
    if (!res.ok) return toast.error(body.error || 'Could not save')
    setData((d) => ({ ...(d ?? {}), ...body }))
    toast.success('Saved')
  }

  if (loadError) return <p className="text-ui-base text-danger">{loadError}</p>
  if (!data) return <p className="text-ui-base text-ink">Loading…</p>
  return (
    <div className="flex flex-col gap-4">
      <p className="text-ui-base text-ink">
        A job shows an amber "Slow" chip at half of these days and a red "Stuck" chip at the full number. A scheduled job is stuck when its date has passed.
      </p>
      <div className="flex flex-col gap-3">
        {STUCK_ROWS.map((r) => (
          <label key={r.key} className="flex flex-wrap items-center gap-3 text-ui-base text-ink">
            <span className="w-48 font-semibold">{r.label}</span>
            <span>Stuck after</span>
            <input
              inputMode="numeric"
              value={days[r.key] ?? ''}
              onChange={(e) => setDays((d) => ({ ...d, [r.key]: e.target.value.replace(/\D/g, '') }))}
              className="min-h-tap w-24 rounded-ui border border-surface-line px-3 text-base"
              aria-label={`${r.label}: stuck after how many days`}
            />
            <span>days</span>
          </label>
        ))}
      </div>
      <label className="flex flex-col gap-1 text-ui-base text-ink">
        <span className="font-semibold">Default job owner</span>
        <select value={owner} onChange={(e) => setOwner(e.target.value)} className="min-h-tap max-w-sm rounded-ui border border-surface-line bg-white px-3 text-base">
          <option value="">No default (jobs without an owner show "No owner")</option>
          {(data.candidates ?? []).map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
        <span>Owns every job nobody picked an owner for. You can still change the owner on any job.</span>
        {data.defaultOwnerProblem ? <span className="font-semibold text-danger">{data.defaultOwnerProblem}</span> : null}
      </label>
      <div>
        <Button onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
      </div>
    </div>
  )
}

export default function JobSetupClient() {
  return (
    <Card>
      <CardContent>
        <Tabs defaultValue="trades">
          <TabsList aria-label="Job setup">
            <TabsTrigger value="trades">Trades</TabsTrigger>
            <TabsTrigger value="categories">Categories</TabsTrigger>
            <TabsTrigger value="workboard">Work board</TabsTrigger>
          </TabsList>
          <TabsContent value="trades" className="pt-4">
            <TradesTab />
          </TabsContent>
          <TabsContent value="categories" className="pt-4">
            <CategoriesTab />
          </TabsContent>
          <TabsContent value="workboard" className="pt-4">
            <WorkBoardTab />
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  )
}
