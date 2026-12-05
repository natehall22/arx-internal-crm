'use client'

import * as React from 'react'
import Link from 'next/link'

import { BottomBar } from '@/components/ui/bottom-bar'
import { PhotoField } from '@/components/ui/photo-field'
import { PageHeader } from '@/components/ui/page-header'
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Dialog, DialogContent, DialogFooter, Field, Input, Select, Textarea, toast } from '@/components/ui'
import {
  DEFAULT_TERM_MONTHS,
  MAX_PER_YEAR,
  MONTH_NAMES,
  MONTH_QUICK_PICKS,
  cleanIncludedServices,
  monthsLabel,
  packagePreview,
  packagePrice,
  type IncludedService,
} from '@/lib/service-packages'
import { PHOTOS_NOT_READY } from '@/lib/photos-copy'
import type { ServicePlanTemplate } from '@/lib/service-plans'

type Load = { ready: boolean; canEdit: boolean; photos?: boolean; templates: ServicePlanTemplate[]; trades: Array<{ slug: string; label: string }>; items: Array<{ id: string; name: string }> }

type Draft = { name: string; price: string; term: string; description: string; trade: string; taxable: boolean; active: boolean; services: IncludedService[] }

const PRICE_KEY = 'monthly'
const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`

function draftFrom(t: ServicePlanTemplate | null, trades: Load['trades']): Draft {
  return {
    name: t?.name ?? '',
    price: t && packagePrice(t) != null ? String(packagePrice(t)) : '',
    term: String(t?.term_months ?? DEFAULT_TERM_MONTHS),
    description: t?.description ?? '',
    trade: t?.trade ?? trades[0]?.slug ?? '',
    taxable: t?.taxable ?? false,
    active: t ? t.active !== false : true,
    services: t ? t.included_services.map((s) => ({ ...s, months: [...s.months] })) : [],
  }
}

/**
 * One membership package on its own page: name, flat monthly price, term, a short description and the included services
 * (what, how many a year, which months) with a per-month preview of the visits it makes. It saves as a plan template through
 * /api/admin/service-plan-templates (admins and owners) — a plan copies it at sale; "Update plans" pushes a change on purpose.
 */
export default function PackageEditor({ id }: { id: string | null }) {
  const [data, setData] = React.useState<Load | null>(null)
  const [failed, setFailed] = React.useState(false)
  const [draft, setDraft] = React.useState<Draft | null>(null)
  const [template, setTemplate] = React.useState<ServicePlanTemplate | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [editing, setEditing] = React.useState<{ index: number | null; service: IncludedService } | null>(null)
  const [behind, setBehind] = React.useState<number | null>(null)
  const [push, setPush] = React.useState<string | null>(null)

  const load = React.useCallback(async () => {
    const res = await fetch('/api/admin/service-plan-templates', { cache: 'no-store' }).catch(() => null)
    if (!res || !res.ok) return setFailed(true)
    const d = (await res.json()) as Load
    setData(d)
    const t = id ? (d.templates.find((x) => x.id === id) ?? null) : null
    setTemplate(t)
    setDraft((cur) => cur ?? draftFrom(t, d.trades))
    if (t) {
      const det = await fetch(`/api/admin/service-plan-templates/${t.id}`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
      setBehind(det ? Number((det as { behind?: number }).behind ?? 0) : null)
    }
  }, [id])
  React.useEffect(() => {
    void load()
  }, [load])

  const preview = React.useMemo(() => packagePreview(draft?.services ?? []), [draft?.services])

  if (failed) return <p className="text-ui-base text-ink">The package couldn’t load. Refresh to try again.</p>
  if (!data || !draft) return null
  if (id && !template) return <p className="text-ui-base text-ink">That package was not found. <Link className="underline" href="/admin/s/jobs#packages">Back to packages</Link></p>
  const d = data
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch })

  const priceNum = Number(draft.price.replace(/[$,\s]/g, ''))
  const problem = !draft.name.trim()
    ? 'Give the package a name'
    : !draft.price.trim() || !Number.isFinite(priceNum) || priceNum < 0
      ? 'Enter the monthly price'
      : draft.services.length === 0
        ? 'Add at least one included service'
        : !draft.trade
          ? 'Pick the service type'
          : null

  async function call(url: string, method: string, body?: unknown): Promise<Record<string, unknown> | null> {
    setBusy(true)
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).catch(() => null)
    const out = (res ? await res.json().catch(() => ({})) : {}) as Record<string, unknown>
    setBusy(false)
    if (!res || !res.ok) {
      toast.error(typeof out.error === 'string' ? out.error : 'Could not save')
      return null
    }
    return out
  }

  async function save() {
    if (!draft || problem) return
    const body = {
      name: draft.name,
      trade: draft.trade,
      description: draft.description,
      taxable: draft.taxable,
      active: draft.active,
      billing_basis: 'per_month',
      term_months: Number(draft.term) || DEFAULT_TERM_MONTHS,
      included_services: draft.services,
      pricing: { fields: [], tiers: [{ key: PRICE_KEY, label: 'Monthly', price: priceNum, billingBasis: 'per_month', conditions: [] }], allowCustom: true },
    }
    const out = template ? await call(`/api/admin/service-plan-templates/${template.id}`, 'PATCH', { ...body, expectedUpdatedAt: template.updated_at }) : await call('/api/admin/service-plan-templates', 'POST', body)
    if (!out) return
    toast.success(template ? 'Package saved — plans already sold keep their copy' : 'Package added')
    const saved = out.template as ServicePlanTemplate | undefined
    if (!template && saved) window.location.assign(`/admin/packages/${saved.id}`)
    else await load()
  }

  async function previewPush() {
    if (!template) return
    const out = await call(`/api/admin/service-plan-templates/${template.id}/apply`, 'POST', { preview: true })
    if (out) setPush(String(out.summary ?? ''))
  }
  async function applyPush() {
    if (!template) return
    const out = await call(`/api/admin/service-plan-templates/${template.id}/apply`, 'POST', { preview: false })
    if (out) {
      toast.success(String(out.summary ?? 'Plans updated'))
      setPush(null)
      await load()
    }
  }

  const sold = draft.services.reduce((n, s) => n + s.per_year, 0)

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={template ? template.name : 'New package'} back={{ href: '/admin/s/jobs#packages', label: 'Packages' }} />
      {!d.ready ? <p className="text-ui-base text-ink">Packages turn on once the database update for them is applied.</p> : null}

      <Card>
        <CardHeader>
          <CardTitle>Package</CardTitle>
          {template && !template.active ? <Badge>Not offered</Badge> : null}
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Field label="Name *">{(a) => <Input {...a} className="text-base" maxLength={120} value={draft.name} onChange={(e) => set({ name: e.target.value })} />}</Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Monthly price *">{(a) => <Input {...a} className="text-base" inputMode="decimal" placeholder="169" value={draft.price} onChange={(e) => set({ price: e.target.value })} />}</Field>
            <Field label="Term (months)">{(a) => <Input {...a} className="text-base" inputMode="numeric" value={draft.term} onChange={(e) => set({ term: e.target.value.replace(/\D/g, '').slice(0, 2) })} />}</Field>
          </div>
          <Field label="Short description">{(a) => <Textarea {...a} className="text-base" rows={2} maxLength={400} placeholder="Essential property care" value={draft.description} onChange={(e) => set({ description: e.target.value })} />}</Field>
          <Field label="Service type">
            {(a) => (
              <Select {...a} className="text-base" value={draft.trade} onChange={(e) => set({ trade: e.target.value })}>
                {d.trades.map((t) => (
                  <option key={t.slug} value={t.slug}>{t.label}</option>
                ))}
              </Select>
            )}
          </Field>
          <label className="flex min-h-tap items-center gap-3 text-ui-base text-ink">
            <input type="checkbox" className="h-6 w-6" checked={draft.taxable} onChange={(e) => set({ taxable: e.target.checked })} />
            Charge sales tax on the monthly price
          </label>
          <label className="flex min-h-tap items-center gap-3 text-ui-base text-ink">
            <input type="checkbox" className="h-6 w-6" checked={draft.active} onChange={(e) => set({ active: e.target.checked })} />
            Offered (can be sold)
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Photo</CardTitle>
        </CardHeader>
        <CardContent>
          {template && d.photos === false ? (
            <p className="text-ui-base text-ink">{PHOTOS_NOT_READY}</p>
          ) : template ? (
            // A photo is not part of the package's saved fields: it saves on its own against the version this page holds (a changed
            // package answers 409), and only then does the page take the new version. No reload: that would pair a new version with a stale draft.
            <PhotoField
              endpoint={`/api/admin/service-plan-templates/${template.id}/image`}
              name={template.name}
              imageUrl={template.image_url ?? null}
              expectedUpdatedAt={template.updated_at}
              canEdit={d.canEdit}
              onChange={(c) => setTemplate((cur) => (cur ? { ...cur, image_url: c.image_url, updated_at: c.updated_at ?? cur.updated_at } : cur))}
            />
          ) : (
            <p className="text-ui-base text-ink">Save the package first, then add its photo.</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Included services</CardTitle>
          <Button size="sm" onClick={() => setEditing({ index: null, service: { key: '', name: '', item_id: null, per_year: 12, months: MONTH_QUICK_PICKS[1].months } })}>+ Add service</Button>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {draft.services.length === 0 ? (
            <p className="text-ui-base text-ink">No services yet. Add what the member gets: mowing, leaf removal, shrub trimming…</p>
          ) : (
            <ul className="divide-y divide-surface-line">
              {draft.services.map((s, i) => (
                <li key={s.key} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <p className="break-words text-ui-base font-semibold text-ink">{s.name}</p>
                    <p className="text-ui-sm text-ink">{s.per_year} a year · {monthsLabel(s.months)}</p>
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setEditing({ index: i, service: { ...s, months: [...s.months] } })}>Edit</Button>
                    <Button size="sm" variant="secondary" onClick={() => set({ services: draft.services.filter((_, x) => x !== i) })}>Remove</Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {draft.services.length ? (
        <Card>
          <CardHeader>
            <CardTitle>Schedule</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <>
              <h3 className="text-ui-base font-semibold text-ink">Visits by month ({sold} services a year)</h3>
              <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
                {preview.map((m) => (
                  <li key={m.month} className="rounded-ui border border-surface-line bg-surface p-2">
                    <p className="text-ui-sm font-semibold text-ink">{m.label}</p>
                    <p className="text-xl font-bold text-ink">{m.visits}</p>
                    <p className="text-ui-sm text-ink">{m.visits === 1 ? 'visit' : 'visits'}</p>
                  </li>
                ))}
              </ul>
              <p className="text-ui-sm text-ink">Visits land on the member’s visit weekday. When two services fall on the same day they are one stop with both on the checklist.</p>
            </>
          </CardContent>
        </Card>
      ) : null}

      {template ? (
        <Card>
          <CardHeader>
            <CardTitle>Plans already sold</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <p className="text-ui-base text-ink">Saving never changes a plan already sold. {behind != null ? `${behind} plan${behind === 1 ? ' is' : 's are'} on an older version.` : ''}</p>
            {behind && behind > 0 ? (
              push !== null ? (
                <div className="flex flex-col gap-2 rounded-ui border border-amber-600 bg-amber-50 p-3">
                  <p className="text-ui-base text-ink">{push}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button loading={busy} onClick={() => void applyPush()}>Update {behind} plan{behind === 1 ? '' : 's'}</Button>
                    <Button variant="secondary" disabled={busy} onClick={() => setPush(null)}>Cancel</Button>
                  </div>
                </div>
              ) : (
                <Button className="self-start" loading={busy} onClick={() => void previewPush()}>Update plans… (see what changes first)</Button>
              )
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <BottomBar nav inlineAt="never">
        {problem ? <p className="min-w-0 flex-1 text-ui-sm font-medium text-ink">{problem}</p> : <span className="flex-1" />}
        <Button loading={busy} disabled={!!problem || !d.ready} onClick={() => void save()}>{template ? 'Save package' : 'Add package'}</Button>
      </BottomBar>

      {editing ? (
        <ServiceDialog
          initial={editing.service}
          items={d.items}
          taken={draft.services.filter((_, i) => i !== editing.index).map((s) => s.name.toLowerCase())}
          onCancel={() => setEditing(null)}
          onSave={(s) => {
            const list = [...draft.services]
            if (editing.index === null) list.push(s)
            else list[editing.index] = s
            // The same clean-up the server runs, so the list the office sees is the list that is saved.
            const r = cleanIncludedServices(list)
            if (!r.ok) return toast.error(r.error)
            set({ services: r.value })
            setEditing(null)
          }}
        />
      ) : null}
    </div>
  )
}

/** "+ Add service": pick from the price book or type a name, how many a year, tick the months (quick picks). */
function ServiceDialog({ initial, items, taken, onCancel, onSave }: { initial: IncludedService; items: Array<{ id: string; name: string }>; taken: string[]; onCancel: () => void; onSave: (s: IncludedService) => void }) {
  const [s, setS] = React.useState<IncludedService>(initial)
  const [count, setCount] = React.useState(String(initial.per_year))
  const [query, setQuery] = React.useState('')
  const matches = query.trim().length >= 2 ? items.filter((i) => i.name.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 6) : []
  const n = Number(count)
  const dup = taken.includes(s.name.trim().toLowerCase())
  const maxFit = 4 * s.months.length
  const error = !s.name.trim()
    ? 'Pick or type the service'
    : dup
      ? 'That service is already in the package'
      : !Number.isInteger(n) || n < 1 || n > MAX_PER_YEAR
        ? `How many a year is 1 to ${MAX_PER_YEAR}`
        : s.months.length === 0
          ? 'Tick at least one month'
          : n > maxFit
            ? `${n} a year does not fit in ${s.months.length} month${s.months.length === 1 ? '' : 's'} (one visit a week at most)`
            : null
  const toggle = (m: number) => setS({ ...s, months: s.months.includes(m) ? s.months.filter((x) => x !== m) : [...s.months, m].sort((a, b) => a - b) })
  return (
    <Dialog open onOpenChange={(o) => !o && onCancel()}>
      <DialogContent title={initial.name ? 'Edit service' : 'Add service'} description="What the member gets, how often, and when.">
        <div className="flex flex-col gap-3">
          <Field label="Service *">{(a) => <Input {...a} className="text-base" maxLength={80} placeholder="Mowing, edging, trimming & blowing" value={s.name} onChange={(e) => setS({ ...s, name: e.target.value, item_id: null })} />}</Field>
          <Field label="Find in your price book" hint="Optional. Picking one fills in the name.">
            {(a) => <Input {...a} className="text-base" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Type 2 letters…" />}
          </Field>
          {matches.length ? (
            <ul className="flex flex-col">
              {matches.map((i) => (
                <li key={i.id}>
                  <button type="button" className="min-h-tap w-full rounded-ui px-2 text-left text-ui-base text-ink hover:bg-surface-subtle" onClick={() => (setS({ ...s, name: i.name, item_id: i.id }), setQuery(''))}>
                    {i.name}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <Field label="How many a year *">{(a) => <Input {...a} className="text-base" inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, '').slice(0, 2))} />}</Field>
          <div>
            <p className="mb-1 text-ui-sm font-semibold text-ink">Which months *</p>
            <div className="mb-2 flex flex-wrap gap-2">
              {MONTH_QUICK_PICKS.map((q) => (
                <Button key={q.label} size="sm" variant="secondary" onClick={() => setS({ ...s, months: [...q.months] })}>{q.label}</Button>
              ))}
            </div>
            <div className="grid grid-cols-4 gap-2">
              {MONTH_NAMES.map((name, i) => {
                const on = s.months.includes(i + 1)
                return (
                  <button
                    key={name}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggle(i + 1)}
                    className={`min-h-tap rounded-ui border text-ui-base font-semibold ${on ? 'border-ink bg-ink text-white' : 'border-surface-line bg-surface text-ink'}`}
                  >
                    {name}
                  </button>
                )
              })}
            </div>
          </div>
          {error ? <p role="alert" className="text-ui-sm font-medium text-danger">{error}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={onCancel}>Cancel</Button>
          <Button disabled={!!error} onClick={() => onSave({ ...s, name: s.name.trim(), per_year: n })}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
