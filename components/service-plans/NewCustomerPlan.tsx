'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import { Plus } from 'lucide-react'

import { cn } from '@/lib/cn'

import AddressAutocomplete from '@/components/AddressAutocomplete'
import CategoryPicker from '@/components/categories/CategoryPicker'
import { useOrgCategories } from '@/hooks/useOrgCategories'
import { Button, Dialog, DialogContent, DialogFooter, Field, Input, Select, Textarea, toast } from '@/components/ui'
import { useCanAddCustomer, useOrgFeatures, useOrgProfile } from '@/hooks/useOrgFeatures'
import { useQuotePackages } from '@/hooks/useQuotePackages'
import PackageTile, { packageTitle } from '@/components/service-plans/PackageTile'
import { quoteBuilderHref } from '@/lib/quotes/package-quote'
import { manualLeadSourcesFor } from '@/lib/lead-sources'
import { NEW_BUILD_CATEGORY } from '@/lib/builder-customer'
import { newLeadGaps } from '@/lib/pipeline-leads'
import { PlanFields, bodyFrom, formFromTemplate, planFormReady, type PlanEditorOptions, type PlanFormValues } from '@/components/service-plans/PlanForm'

type Who = { name: string; phone: string; email: string; address_line1: string; city: string; state: string; zip: string; access_notes: string }
/** The sheet's button bar: flush with the sheet's bottom edge. */
const FOOTER = 'sticky bottom-0 bg-surface pt-2 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-5'
const EMPTY: Who = { name: '', phone: '', email: '', address_line1: '', city: '', state: '', zip: '', access_notes: '' }

/**
 * A company whose work is not priced from a roof (lawn, cleaning: `squaresPricing` off) gets "+ New customer" instead: ONE
 * sheet for when a customer calls — who and where — then three ways to finish: Save as lead (POST /api/leads), Start a quote
 * (the same lead, its opportunity via /api/leads/[id]/opportunity, then the quote builder) or Start a plan (the plan form below,
 * POST /api/service-plans). No new writers. Roofing never sees it.
 *
 * A BUILDER (category new-build, property tools on) is a customer whose work is lots, not a lead: the sheet shows one button, "Save builder"
 * (POST /api/customers: the customer only, no lead, no deal), and opens the file where Add lots is. Address is optional there (an office
 * address is often not known yet; the customer gets no property until lots are added).
 *
 * "+ New customer + plan": the office's common job for a service company — a new customer signing up for mowing — in one
 * sheet: who, where, which plan. Uses the same plan form as the Customer File (PlanForm). Shows nothing when the company
 * doesn't use service plans or this person can't start one (GET /api/service-plans answers 403 / 404).
 */
export default function NewCustomerPlan({ onCreated, size = 'sm', className, hideTrigger = false, startRef, onAvailable, planTemplate, variant, iconOnPhone = false }: { onCreated?: (customerId: string) => void; /** A plan / package to start with: the quote opens with it on, the plan form opens on it. */ planTemplate?: string | null; size?: 'sm' | 'md' | 'lg'; className?: string; /** 'secondary' where the page already has its one solid button. */ variant?: 'primary' | 'secondary'; /** On a phone the button is a plus (the words stay its name), so it fits on the title row. */ iconOnPhone?: boolean; /** A menu owns the button: render only the sheet and hand it `start` through startRef. */ hideTrigger?: boolean; startRef?: React.MutableRefObject<(() => void) | null>; /** Tells a menu whether the start is offered (and its label) once the plan options are known: null = not offered. */ onAvailable?: (label: string | null) => void }) {
  const router = useRouter()
  const done = (id: string) => (onCreated ? onCreated(id) : router.push(`/c/${id}`))
  const [options, setOptions] = React.useState<PlanEditorOptions | null>(null)
  const [open, setOpen] = React.useState(false)
  const [who, setWho] = React.useState<Who>(EMPTY)
  const [form, setForm] = React.useState<PlanFormValues | null>(null)
  const [saving, setSaving] = React.useState(false)
  const [category, setCategory] = React.useState<string | null>(null)
  const categories = useOrgCategories()
  const features = useOrgFeatures()
  const startAll = !features.squaresPricing
  const leadSources = manualLeadSourcesFor(useOrgProfile().hiddenLeadSources)
  const [phase, setPhase] = React.useState<'who' | 'plan'>('who')
  const [source, setSource] = React.useState('')
  const [busy, setBusy] = React.useState<'lead' | 'quote' | 'builder' | null>(null)
  /** Set from the first tap until the sheet reopens: a double tap can never send Save builder twice. */
  const builderTap = React.useRef(false)
  const canAdd = useCanAddCustomer()
  const isBuilder = startAll && phase === 'who' && features.projectTools && category === NEW_BUILD_CATEGORY
  // A package to quote: the caller's (a package card's Quote) or one the person taps here. Set = quote mode (Start a quote is THE button).
  const packages = useQuotePackages(startAll)
  const [chosen, setChosen] = React.useState<string | null>(null)
  const quoteTemplate = planTemplate ?? chosen
  const quotePkg = quoteTemplate ? packages.find((x) => x.id === quoteTemplate) ?? null : null

  React.useEffect(() => {
    let live = true
    void fetch('/api/service-plans', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<PlanEditorOptions>) : null))
      .catch(() => null)
      .then((o) => live && setOptions(o))
    return () => {
      live = false
    }
  }, [])
  const offered = !(!options && !startAll)
  const onAvailableRef = React.useRef(onAvailable)
  onAvailableRef.current = onAvailable
  React.useEffect(() => {
    onAvailableRef.current?.(offered ? (startAll ? 'New customer' : 'New customer + plan') : null)
  }, [offered, startAll])
  // No plan access: roofing shows nothing (as before); a start-everything sheet still offers lead and quote.
  if (!options && !startAll) return null
  const d = options

  const start = () => {
    setWho(EMPTY)
    setCategory(null)
    setSource('')
    setPhase('who')
    setChosen(null)
    builderTap.current = false
    setForm(d ? formFromTemplate(d.templates.find((t) => t.id === planTemplate) ?? d.templates[0] ?? null, d) : null)
    setOpen(true)
  }

  /** The lead writer (POST /api/leads, same body as the New Lead form). Returns the lead id, or null after telling the person why. */
  async function createLead(): Promise<{ id: string; address: string } | null> {
    const address = [who.address_line1.trim(), [who.city.trim(), [who.state.trim(), who.zip.trim()].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ')
    const res = await fetch('/api/leads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ homeowner_name: who.name.trim() || null, phone: who.phone.trim() || null, email: who.email.trim() || null, address_text: address || null, category, source: source || null }),
    }).catch(() => null)
    const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string; lead_id?: string }
    if (!res || !res.ok || !out.lead_id) {
      toast.error(out.error || 'Could not save')
      return null
    }
    return { id: out.lead_id, address }
  }

  /** "Save builder": the customer only (POST /api/customers), then its file, where Add lots is. */
  async function saveBuilder() {
    if (builderTap.current) return
    builderTap.current = true
    setBusy('builder')
    const address = [who.address_line1.trim(), [who.city.trim(), [who.state.trim(), who.zip.trim()].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ')
    const res = await fetch('/api/customers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: who.name.trim(), phone: who.phone.trim() || null, email: who.email.trim() || null, address_text: address || null, category }),
    }).catch(() => null)
    const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string; customerId?: string; name?: string | null; matchedExisting?: boolean }
    setBusy(null)
    if (!res || !res.ok || !out.customerId) {
      builderTap.current = false
      toast.error(out.error || 'Could not save')
      return
    }
    // A matched customer is named as stored (the typed name may differ), and its category is never changed.
    toast.success(out.matchedExisting ? `${out.name || who.name.trim()} is already a customer` : `${who.name.trim()} saved. Add the lots next.`)
    setOpen(false)
    // Always the file (where Add lots is), even when a menu passed onCreated (the Visits board would stay put).
    router.push(`/c/${out.customerId}`)
  }

  async function saveAsLead() {
    // The New Lead form's rule: never save one that would not show in Leads. The button already needs a name.
    if (newLeadGaps({ name: who.name, phone: who.phone, email: who.email, address: who.address_line1, source })) return void toast.error('Add a phone number or an email.')
    setBusy('lead')
    const lead = await createLead()
    setBusy(null)
    if (!lead) return
    toast.success(`${who.name.trim()} saved as a lead`)
    setOpen(false)
    router.push(`/leads/${lead.id}`)
  }

  async function startQuote() {
    setBusy('quote')
    const lead = await createLead()
    if (!lead) return setBusy(null)
    // The same call the lead page's "create opportunity" makes: it makes the customer (customerIdForLead) and the deal the quote hangs on.
    const res = await fetch(`/api/leads/${lead.id}/opportunity`, { method: 'POST', credentials: 'same-origin' }).catch(() => null)
    const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string; opportunity_id?: string }
    setBusy(null)
    setOpen(false)
    if (!res || !res.ok || !out.opportunity_id) {
      toast.error(out.error || 'Saved as a lead, but the quote could not start. Open the lead to try again.')
      router.push(`/leads/${lead.id}`)
      return
    }
    router.push(quoteBuilderHref({ opportunityId: out.opportunity_id, customerName: who.name.trim(), customerAddress: lead.address, planTemplate: quoteTemplate }))
  }
  const set = (patch: Partial<PlanFormValues>) => setForm((f) => (f ? { ...f, ...patch } : f))
  const w = (patch: Partial<Who>) => setWho((x) => ({ ...x, ...patch }))

  async function save() {
    if (!form) return
    setSaving(true)
    const { name, phone, email, ...property } = who
    const res = await fetch('/api/service-plans', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ customer: { name, phone, email, category }, property, plan: bodyFrom(form, true) }),
    }).catch(() => null)
    const out = (res ? await res.json().catch(() => ({})) : {}) as { error?: string; customerId?: string | null; matchedExisting?: boolean }
    setSaving(false)
    if (!res || !res.ok) {
      toast.error(out.error || 'Could not save')
      if (out.customerId) done(out.customerId)
      return
    }
    toast.success(out.matchedExisting ? `Plan started — added to ${name}, who was already a customer` : `${name} added — visits are on the calendar`)
    setOpen(false)
    if (out.customerId) done(out.customerId)
  }

  if (startRef) startRef.current = start

  return (
    <>
      {hideTrigger ? null : (
        <Button size={size} variant={variant} className={cn(iconOnPhone && 'max-sm:min-w-tap max-sm:px-0', className)} onClick={start}>
          {iconOnPhone ? <Plus aria-hidden="true" className="h-5 w-5 sm:hidden" strokeWidth={2} /> : null}
          <span className={iconOnPhone ? 'max-sm:sr-only' : undefined}>{startAll ? '+ New customer' : '+ New customer + plan'}</span>
        </Button>
      )}
      {open && (form || startAll) ? (
        <Dialog open onOpenChange={(o) => !o && !saving && busy === null && setOpen(false)}>
          <DialogContent
            // No padding under the sticky button bar, which would leave it floating with fields showing below; the bar pads itself.
            className="scroll-pb-40 pb-0 sm:pb-0"
            title={isBuilder ? 'New builder' : startAll && quotePkg ? `Quote: ${packageTitle(quotePkg)}` : startAll ? 'New customer' : 'New customer + plan'}
            description={isBuilder ? 'Saves the builder as a customer. Then add its lots.' : startAll && quoteTemplate ? 'Who and where. Then start the quote with this package on it.' : startAll ? 'Who and where. Then save a lead, start a quote or start a plan.' : 'Who, where, and which plan. Visits go on the calendar right away.'}
          >
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault()
                // Enter in a field must not start a plan while the person is still choosing how to finish.
                if (startAll && phase === 'who') return
                void save()
              }}
            >
              <Field label="Customer name *">{(a) => <Input {...a} className="text-base" autoComplete="name" maxLength={120} value={who.name} onChange={(e) => w({ name: e.target.value })} />}</Field>
              <Field label="Phone">{(a) => <Input {...a} type="tel" inputMode="tel" autoComplete="tel" className="text-base" maxLength={40} value={who.phone} onChange={(e) => w({ phone: e.target.value })} />}</Field>
              {startAll ? <Field label="Email (optional)">{(a) => <Input {...a} type="email" inputMode="email" autoComplete="email" className="text-base" maxLength={200} value={who.email} onChange={(e) => w({ email: e.target.value })} />}</Field> : null}
              <Field label={isBuilder ? 'Street address (optional)' : 'Street address *'}>{(a) => <AddressAutocomplete {...a} autoComplete="address-line1" className="text-base" maxLength={200} value={who.address_line1} onChange={(v) => w({ address_line1: v })} onPick={(p) => setWho((x) => ({ ...x, address_line1: [p.line, p.unit].filter(Boolean).join(' '), city: p.city || x.city, state: p.state || x.state, zip: p.zip || x.zip }))} />}</Field>
              <div className="grid grid-cols-[1fr_5rem_6rem] gap-2">
                <Field label="City">{(a) => <Input {...a} autoComplete="address-level2" className="text-base" value={who.city} onChange={(e) => w({ city: e.target.value })} />}</Field>
                <Field label="State">{(a) => <Input {...a} autoComplete="address-level1" className="text-base" maxLength={20} value={who.state} onChange={(e) => w({ state: e.target.value })} />}</Field>
                <Field label="ZIP">{(a) => <Input {...a} inputMode="numeric" autoComplete="postal-code" className="text-base" maxLength={10} value={who.zip} onChange={(e) => w({ zip: e.target.value })} />}</Field>
              </div>
              {categories && categories.some((c) => c.active) ? (
                <div className="flex flex-col gap-1">
                  <span className="text-ui-sm font-semibold text-ink">Category (optional)</span>
                  <CategoryPicker options={categories} value={category} onChange={setCategory} />
                </div>
              ) : null}
              {startAll && !isBuilder ? (
                <Field label="Where did they hear about us? (optional)">
                  {(a) => (
                    <Select {...a} className="text-base" value={source} onChange={(e) => setSource(e.target.value)}>
                      <option value="">Select source</option>
                      {leadSources.map((s) => (
                        <option key={s.value} value={s.value}>{s.label}</option>
                      ))}
                    </Select>
                  )}
                </Field>
              ) : null}
              {!startAll || phase === 'plan' ? <Field label="Gate code / access (optional)">{(a) => <Textarea {...a} className="text-base" rows={2} maxLength={1000} value={who.access_notes} onChange={(e) => w({ access_notes: e.target.value })} />}</Field> : null}
              {startAll && !isBuilder && phase === 'who' && !planTemplate && packages.length > 0 ? (
                <fieldset className="flex flex-col gap-2" data-testid="sheet-packages">
                  <legend className="text-ui-sm font-semibold text-ink">Quote a package (optional)</legend>
                  <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {packages.map((p) => (
                      <li key={p.id} className="flex flex-col">
                        <PackageTile pkg={p} selected={chosen === p.id}>
                          <Button type="button" variant={chosen === p.id ? 'primary' : 'secondary'} className="min-h-tap flex-1" aria-pressed={chosen === p.id} onClick={() => setChosen((c) => (c === p.id ? null : p.id))}>
                            {chosen === p.id ? 'Chosen — tap to clear' : 'Choose'}
                          </Button>
                        </PackageTile>
                      </li>
                    ))}
                  </ul>
                </fieldset>
              ) : null}
              {isBuilder ? (
                <DialogFooter className={cn(FOOTER, 'flex-col sm:flex-row')}>
                  <Button type="button" variant="secondary" className="min-h-tap" disabled={busy !== null} onClick={() => setOpen(false)}>
                    Cancel
                  </Button>
                  {canAdd === false ? (
                    <p className="text-ui-sm font-semibold text-ink" data-testid="builder-office-only">Only the office can add a builder. Ask an owner or admin.</p>
                  ) : (
                    <Button type="button" className="min-h-tap" loading={busy === 'builder'} disabled={busy !== null || !who.name.trim()} onClick={() => void saveBuilder()}>
                      {busy === 'builder' ? 'Saving...' : 'Save builder'}
                    </Button>
                  )}
                </DialogFooter>
              ) : startAll && phase === 'who' ? (
                <DialogFooter className={cn(FOOTER, 'flex-col sm:flex-row')}>
                  <Button type="button" variant="secondary" className="min-h-tap" disabled={busy !== null} onClick={() => setOpen(false)}>
                    Cancel
                  </Button>
                  <Button type="button" variant="secondary" className="min-h-tap" loading={busy === 'lead'} disabled={busy !== null || !who.name.trim()} onClick={() => void saveAsLead()}>
                    {busy === 'lead' ? 'Saving...' : 'Save as lead'}
                  </Button>
                  <Button type="button" variant={quoteTemplate ? 'primary' : 'secondary'} className="min-h-tap" loading={busy === 'quote'} disabled={busy !== null || !who.name.trim() || !who.address_line1.trim()} onClick={() => void startQuote()}>
                    {busy === 'quote' ? 'Saving...' : 'Start a quote'}
                  </Button>
                  {/* Quoting a package: the plan path is hidden (a package is sold by its quote). */}
                  {d && form && !quoteTemplate ? (
                    <Button type="button" className="min-h-tap" disabled={busy !== null || !who.name.trim() || !who.address_line1.trim()} onClick={() => setPhase('plan')}>
                      Start a plan
                    </Button>
                  ) : null}
                </DialogFooter>
              ) : d && form ? (
                <>
                  <PlanFields
                    key={form.template_id}
                    d={d}
                    f={form}
                    set={set}
                    plan={null}
                    onTemplate={(t) => setForm({ ...formFromTemplate(t, d), start_date: form.start_date, default_sub_id: form.default_sub_id })}
                  />
                  <DialogFooter className={FOOTER}>
                    <Button type="button" variant="secondary" disabled={saving} onClick={() => (startAll ? setPhase('who') : setOpen(false))}>
                      {startAll ? 'Back' : 'Cancel'}
                    </Button>
                    <Button type="submit" loading={saving} disabled={!who.name.trim() || !who.address_line1.trim() || !planFormReady(form, false)}>
                      {saving ? 'Saving...' : 'Start plan'}
                    </Button>
                  </DialogFooter>
                </>
              ) : null}
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  )
}
