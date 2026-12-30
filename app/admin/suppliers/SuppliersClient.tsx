'use client'

import { useLeaveForm } from '@/components/ui/confirm-dialog'
import { useRoofingWord } from '@/hooks/useOrgFeatures'
import { useSubWords } from '@/hooks/useSubWords'
import { useCallback, useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import SettingsShell from '@/components/admin/SettingsShell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { EmptyState, LoadFailed } from '@/components/ui/empty-state'
import { Input, Select, Textarea } from '@/components/ui/field'
import { ListCard, ListRow } from '@/components/ui/list'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/cn'

type LogEntry = { at: string; by: string | null; action: string; lines: string[] }
type Supplier = {
  id?: string
  updated_at?: string
  name: string
  active: boolean
  order_email: string | null
  order_cc_emails: string[] | null
  account_number: string | null
  default_branch: string | null
  default_delivery_notes: string | null
  default_for_trades: string[] | null
  connection_type: 'email' | 'api' | null
  vendor_type?: 'supplier' | 'sub' | 'both'
  phone?: string | null
  contact_name?: string | null
  trades?: string[] | null
  sub_contractor_id?: string | null
  last_order?: { to: string; at: string | null; po: string } | null
  log?: LogEntry[]
}

const EMPTY: Supplier = {
  name: '', active: true, order_email: '', order_cc_emails: [], account_number: '', default_branch: '',
  default_delivery_notes: '', default_for_trades: [], connection_type: 'email',
  vendor_type: 'supplier', phone: '', contact_name: '', trades: [],
}
type UnlinkedSub = { id: string; name: string; contact_name: string | null; phone: string | null; email: string | null; services: string[] }
const TYPE_LABEL = { supplier: 'Supplier', sub: 'Subcontractor', both: 'Supplier + sub' } as const

const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/
const fieldLabel = 'flex flex-col gap-1.5 text-ui-sm font-semibold text-ink'

const splitList = (v: string) => v.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean)
const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '')

export default function SuppliersClient() {
  const rw = useRoofingWord()
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const [unlinkedSubs, setUnlinkedSubs] = useState<UnlinkedSub[]>([])
  const [linksOn, setLinksOn] = useState(false)
  const w = useSubWords()
  const crewWord = w('subcontractor', 'one', { lower: true })
  const [crewNames, setCrewNames] = useState<Record<string, string>>({})
  const [linking, setLinking] = useState<string | null>(null)
  const [filter, setFilter] = useState<'all' | 'supplier' | 'sub'>('all')
  const [vendorTradesText, setVendorTradesText] = useState('')
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<Supplier | null>(null)
  const [ccText, setCcText] = useState('')
  const [tradesText, setTradesText] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/suppliers').catch(() => null)
    const json = res ? await res.json().catch(() => null) : null
    setFailed(!res?.ok || !json)
    if (!res?.ok || !json) return setLoaded(true)
    setSuppliers(json.suppliers)
    setUnlinkedSubs(json.unlinkedSubs ?? [])
    setCrewNames(json.crewNames ?? {})
    setLinksOn(json.linksOn === true)
    setLoaded(true)
  }, [])
  useEffect(() => { void load() }, [load])

  // Two lists, linked: this vendor is that crew on the schedule, so a bill can see its insurance and W-9.
  const link = async (s: Supplier, subContractorId: string | null) => {
    if (!s.id || linking) return
    setLinking(s.id)
    const res = await fetch('/api/admin/suppliers', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vendorId: s.id, subContractorId }) }).catch(() => null)
    const json = (await res?.json().catch(() => null)) as { error?: string } | null
    setMessage(res?.ok ? 'Saved.' : json?.error || 'Could not save the link. Try again.')
    await load()
    setLinking(null)
  }

  const openEditor = (s: Supplier) => {
    setDraft({ ...s })
    setCcText((s.order_cc_emails ?? []).join(', '))
    setTradesText((s.default_for_trades ?? []).join(', '))
    setVendorTradesText((s.trades ?? []).join(', '))
    setFormError(null)
  }

  const validate = (d: Supplier): string | null => {
    if (!d.name.trim()) return 'Name is required.'
    const email = (d.order_email ?? '').trim()
    if (email && !EMAIL_RE.test(email)) return 'Order email must be one valid address like orders@supplier.com.'
    const bad = splitList(ccText).find((e) => !EMAIL_RE.test(e))
    if (bad) return `CC address "${bad}" is not a valid email.`
    return null
  }

  const form = useLeaveForm(draft !== null, saving, () => setDraft(null))
  const save = async () => {
    if (!draft) return
    const problem = validate(draft)
    if (problem) return setFormError(problem)
    setSaving(true)
    setFormError(null)
    const res = await fetch('/api/admin/suppliers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...draft, order_cc_emails: splitList(ccText), default_for_trades: splitList(tradesText), trades: splitList(vendorTradesText) }),
    })
    const json = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) return setFormError(json.error || 'Could not save')
    setMessage(json.unchanged ? 'No changes to save.' : 'Saved.')
    setDraft(null)
    await load()
  }

  const wanted = query.trim().toLowerCase()
  const shown = suppliers
    .filter((s) => filter === 'all' || (s.vendor_type ?? 'supplier') === filter || s.vendor_type === 'both')
    .filter((s) => !wanted || [s.name, s.order_email, s.contact_name, s.phone].some((v) => v?.toLowerCase().includes(wanted)))
  const add = <Button onClick={() => openEditor({ ...EMPTY })}>Add vendor</Button>

  return (
    <SettingsShell
      title="Vendors"
      subtitle="Everyone you buy from or hire. Purchase orders are emailed to them. Only owners can change this, and every change is logged."
      primary={suppliers.length > 0 ? add : undefined}
    >
      {message && <Card role="status" className="p-4 text-ui-sm">{message}</Card>}
      {!loaded ? (
        <p className="text-ui-base text-ink">Loading…</p>
      ) : failed ? (
        <LoadFailed what="vendors" onRetry={() => { setLoaded(false); void load() }} />
      ) : suppliers.length === 0 ? (
        <EmptyState title="No vendors yet" body="Add the first supplier or subcontractor you order from." action={add} />
      ) : (
        <div className="flex flex-col gap-4">
          <Tabs value={filter} onValueChange={(v) => setFilter(v as typeof filter)}>
            <TabsList aria-label="Show">
              <TabsTrigger value="all">All</TabsTrigger>
              <TabsTrigger value="supplier">Suppliers</TabsTrigger>
              <TabsTrigger value="sub">Subs</TabsTrigger>
            </TabsList>
          </Tabs>
          <Input type="search" aria-label="Search vendors" placeholder="Search name, email or phone" icon={<Search className="h-4 w-4" />} value={query} onChange={(e) => setQuery(e.target.value)} onClear={() => setQuery('')} />
          {shown.length === 0 ? (
            <EmptyState title="No vendors match" body="Try another tab or search." />
          ) : (
            <ListCard>
              {shown.map((s) => (
                <ListRow
                  key={s.id}
                  title={<>{s.name} <span className="text-ui-sm font-normal">· {TYPE_LABEL[s.vendor_type ?? 'supplier']}</span></>}
                  value={s.active ? undefined : <Badge>Inactive</Badge>}
                  actions={<Button variant="secondary" size="sm" aria-label={`Edit ${s.name}`} onClick={() => openEditor(s)}>Edit</Button>}
                >
                  <span className="break-words">{s.order_email ? s.order_email : <Badge tone="warning">Missing order email</Badge>}</span>
                  <span className="break-words">
                    Default for {(s.default_for_trades ?? []).join(', ') || 'no trades'} ·{' '}
                    {s.connection_type === 'api' ? 'Sent by supplier API · ' : s.order_email ? 'Sent by email · ' : ''}
                    {s.last_order ? <>Last order {when(s.last_order.at)} ({s.last_order.po}){s.last_order.to && s.last_order.to !== s.order_email ? ` to ${s.last_order.to}` : ''}</> : 'No order sent yet'}
                  </span>
                  {linksOn && (s.sub_contractor_id || (s.vendor_type ?? 'supplier') !== 'supplier') ? (
                    <label className={cn(fieldLabel, 'max-w-sm pt-1')}>Same as {crewWord}
                      <Select value={s.sub_contractor_id ?? ''} disabled={linking !== null} onChange={(e) => void link(s, e.target.value || null)}>
                        <option value="">Not linked</option>
                        {s.sub_contractor_id && !crewNames[s.sub_contractor_id] ? <option value={s.sub_contractor_id}>No longer active</option> : null}
                        {Object.entries(crewNames).filter(([id]) => id === s.sub_contractor_id || unlinkedSubs.some((u) => u.id === id)).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                      </Select>
                    </label>
                  ) : null}
                  {(s.log ?? []).length > 0 && (
                    <details>
                      <summary className="flex min-h-tap cursor-pointer items-center font-semibold">Change history ({s.log!.length})</summary>
                      <ul className="divide-y divide-surface-line">
                        {s.log!.map((l, i) => (
                          <li key={i} className="py-2">
                            <div className="font-semibold">{l.action} · {new Date(l.at).toLocaleString()} · {l.by ?? 'someone'}</div>
                            {l.lines.map((line) => <div key={line} className="break-words">{line}</div>)}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </ListRow>
              ))}
            </ListCard>
          )}
        </div>
      )}

      {unlinkedSubs.length > 0 && (
        <Card className="flex flex-col gap-4 p-4 sm:p-6">
          <h2 className="look-card-title text-xl font-semibold text-ink">Add a subcontractor you already schedule</h2>
          <ul className="flex flex-wrap gap-2">
            {unlinkedSubs.map((u) => (
              <li key={u.id} className="max-sm:w-full">
                <Button variant="secondary" className="whitespace-normal max-sm:w-full" onClick={() => openEditor({ ...EMPTY, name: u.name, vendor_type: 'sub', order_email: u.email ?? '', phone: u.phone ?? '', contact_name: u.contact_name ?? '', trades: u.services ?? [], sub_contractor_id: u.id })}>
                  Add {u.name} to vendors
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {draft && (
        <Dialog open onOpenChange={(o) => { if (!o) void form.leave() }}>
          <DialogContent title={draft.id ? 'Edit vendor' : 'Add vendor'} showClose className="sm:max-w-2xl" onChange={form.touch} onInteractOutside={(e) => e.preventDefault()}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className={fieldLabel}>Name
                <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} autoComplete="off" />
              </label>
              <label className={fieldLabel}>Type
                <Select value={draft.vendor_type ?? 'supplier'} onChange={(e) => setDraft({ ...draft, vendor_type: e.target.value as 'supplier' | 'sub' | 'both' })}>
                  <option value="supplier">Supplier (materials)</option>
                  <option value="sub">Subcontractor (labor)</option>
                  <option value="both">Both</option>
                </Select>
              </label>
              <label className={fieldLabel}>Order email
                <Input type="email" inputMode="email" autoCapitalize="none" value={draft.order_email ?? ''} onChange={(e) => setDraft({ ...draft, order_email: e.target.value })} placeholder="orders@supplier.com" />
              </label>
              <label className={fieldLabel}>CC emails (comma separated)
                <Input inputMode="email" autoCapitalize="none" value={ccText} onChange={(e) => setCcText(e.target.value)} />
              </label>
              <label className={fieldLabel}>Contact name
                <Input value={draft.contact_name ?? ''} onChange={(e) => setDraft({ ...draft, contact_name: e.target.value })} />
              </label>
              <label className={fieldLabel}>Phone
                <Input type="tel" inputMode="tel" value={draft.phone ?? ''} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} />
              </label>
              <label className={fieldLabel}>{rw('Trades they cover (e.g. landscaping, gutters)', 'Trades they cover (e.g. landscaping, irrigation)')}
                <Input value={vendorTradesText} onChange={(e) => setVendorTradesText(e.target.value)} />
              </label>
              <label className={fieldLabel}>Account number
                <Input value={draft.account_number ?? ''} onChange={(e) => setDraft({ ...draft, account_number: e.target.value })} />
              </label>
              <label className={fieldLabel}>Default branch
                <Input value={draft.default_branch ?? ''} onChange={(e) => setDraft({ ...draft, default_branch: e.target.value })} />
              </label>
              <label className={fieldLabel}>{rw('Default for trades (e.g. roofing, gutters)', 'Default for trades (e.g. mowing, irrigation)')}
                <Input value={tradesText} onChange={(e) => setTradesText(e.target.value)} />
              </label>
              <label className={cn(fieldLabel, 'sm:col-span-2')}>Delivery notes (added to every order)
                <Textarea rows={3} value={draft.default_delivery_notes ?? ''} onChange={(e) => setDraft({ ...draft, default_delivery_notes: e.target.value })} />
              </label>
              <label className={fieldLabel}>How orders are sent
                <Select value={draft.connection_type ?? 'email'} onChange={(e) => setDraft({ ...draft, connection_type: e.target.value as 'email' | 'api' })}>
                  <option value="email">Email the order sheet</option>
                  <option value="api">Supplier API (only works once a connection is installed)</option>
                </Select>
              </label>
              <label className="flex min-h-tap items-center gap-3 self-end text-ui-sm font-semibold text-ink">
                <Checkbox checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} />
                Active
              </label>
            </div>
            {formError && <p role="alert" className="text-ui-base font-semibold text-danger">{formError}</p>}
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
