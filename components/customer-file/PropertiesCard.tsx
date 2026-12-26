'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import * as React from 'react'

import { CustomFieldInputs, draftFrom, patchFrom, saveCustomFieldValues, type DraftValues } from '@/components/custom-fields/CustomFieldsCard'
import AgreementLine from '@/components/ops/AgreementLine'
import { AGREEMENT_NEEDED, developmentAgreementHref } from '@/lib/development-agreements'
import AddressAutocomplete from '@/components/AddressAutocomplete'
import AddLotsSheet from '@/components/customer-file/AddLotsSheet'
import { useLotsChanged } from '@/lib/customer-file/quick-events'
import DevelopmentPicker from '@/components/customer-file/DevelopmentPicker'
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Dialog, DialogContent, DialogFooter, Field, Input, Textarea, toast } from '@/components/ui'
import { displayFieldValue, fieldsToShow, type CustomFieldDefinition } from '@/lib/custom-fields'
import type { CustomerExtras } from '@/lib/customer-file/customer-extras'
import { builderLineOf } from '@/lib/builder-customer'
import { developmentBoardHref } from '@/lib/development-board'
import { hasPlaceholderLotAddress } from '@/lib/lots'
import { PROPERTY_LIMITS, areaMeasureHref, developmentKey, propertiesDisplayMode, propertyMapHref, propertyRowLines, type Property } from '@/lib/properties'

export type Form = {
  label: string
  community: string
  lot: string
  address_line1: string
  address_line2: string
  city: string
  state: string
  zip: string
  notes: string
  access_notes: string
  /** Google's pin for the street / city / ZIP last picked from the suggestions; sent only while the address still matches it (`pin`); once it differs the old pin is cleared (null). */
  lat: number | null
  lng: number | null
  pin: string
}

const pinKey = (f: Pick<Form, 'address_line1' | 'address_line2' | 'city' | 'state' | 'zip'>) => [f.address_line1, f.address_line2, f.city, f.state, f.zip].join('|')

const EMPTY: Form = { label: '', community: '', lot: '', address_line1: '', address_line2: '', city: '', state: '', zip: '', notes: '', access_notes: '', lat: null, lng: null, pin: pinKey({ address_line1: '', address_line2: '', city: '', state: '', zip: '' }) }

function formFrom(p: Property): Form {
  // A backfilled property has only the one-line address: it starts in line 1 so the edit keeps it whole.
  const hasParts = !!(p.address_line1 || p.city || p.state || p.zip)
  return {
    label: p.label ?? '',
    community: p.community ?? '',
    lot: p.lot ?? '',
    address_line1: hasParts ? p.address_line1 ?? '' : p.address_text,
    address_line2: hasParts ? p.address_line2 ?? '' : '',
    city: hasParts ? p.city ?? '' : '',
    state: hasParts ? p.state ?? '' : '',
    zip: hasParts ? p.zip ?? '' : '',
    notes: p.notes ?? '',
    access_notes: p.access_notes ?? '',
    lat: null,
    lng: null,
    pin: '',
  }
}

/** The pin to send with a save: nothing while the address is as loaded; the picked pin while it still matches the pick; null (clears the old pin) once the address differs. */
export function pinPatch(f: Form): { lat?: number | null; lng?: number | null } {
  if (f.pin !== pinKey(f)) return { lat: null, lng: null }
  if (f.lat !== null && f.lng !== null) return { lat: f.lat, lng: f.lng }
  return {}
}

/** formFrom + the pin key of the loaded address, so an unchanged address sends no pin and a changed one clears it. */
export function loadedForm(p: Property): Form {
  const f = formFrom(p)
  return { ...f, pin: pinKey(f) }
}

/**
 * Customer File → Properties: the places this customer owns or manages (commercial accounts have many). List, add, edit,
 * turn off / on (never delete — deals, jobs and crew visits keep pointing at it). Gate / access notes only reach people
 * allowed to see them (the server blanks them otherwise). Saves through /api/customers/[id]/properties and
 * /api/properties/[id]; property custom fields through /api/custom-fields/values.
 */
export default function PropertiesCard({
  customerId,
  initial,
  ready,
  canEdit,
  accessNotes,
  propertyFields,
  lots = null,
  builder = false,
  builderChip,
  hideAddLots = false,
  canMeasure = false,
  measured,
  opportunityId = null,
  headerOnly = false, phoneInMore = false,
  headerAdd = false,
  propertiesHref = '#properties',
}: {
  customerId: string
  initial: Property[]
  ready: boolean
  canEdit: boolean
  accessNotes: boolean
  propertyFields: CustomFieldDefinition[]
  /** Developments + lots tools (property tools on): the development pick-list, trades, and whether the viewer may make jobs. Null = off. */
  lots?: CustomerExtras['lots']
  /** A builder customer (lib/builder-customer.ts): always the full card, titled Developments & lots, Add lots a real button in its header. */
  builder?: boolean
  /** The no-deal builder page (no file header above): the category chip, and under it the "N lots in M developments" line, go in this card's header. */
  builderChip?: string
  /** The page header already carries Add lots (the deal file's bottom bar): this card hides its own, so Add lots shows once. */
  hideAddLots?: boolean
  /** The viewer may use the area measure tool (extras.areaMeasure.canMeasure): each expanded lot of a builder gets a Measure link. */
  canMeasure?: boolean
  /** The newest saved measurement per property (builder lots): shown as a slim line that reopens it (`from=`). */
  measured?: Record<string, { id: string; text: string }>
  /** The deal this page is open on: a measurement started from here ties to it and Back returns to it. */
  opportunityId?: string | null
  /** The header's copy: ONLY the "+ Add property" button (people who may edit), an "N properties" link (2+ active) and the one add dialog. Mounted by the file header / no-deal contact card so the button shows without opening Overview. */
  headerOnly?: boolean
  /** The page's header carries "+ Add property": this card hides its own add button / "+ Add another property" link (Add lots stays) and refreshes the page after a change so the header's count stays right. */
  headerAdd?: boolean
  /** The Customer File header lists these adds in its More menu on a phone, so the buttons hide there. */
  phoneInMore?: boolean
  /** Where the header's "N properties" link goes (the deal file opens its Overview first). */
  propertiesHref?: string
}) {
  const router = useRouter()
  const [properties, setProperties] = React.useState(initial)
  // A page refresh (the header added a property) hands down a new list: it is the truth.
  const firstInitial = React.useRef(true)
  React.useEffect(() => {
    if (firstInitial.current) { firstInitial.current = false; return }
    setProperties(initial)
  }, [initial])
  const [editing, setEditing] = React.useState<{ id: string | null; form: Form; fields: DraftValues } | null>(null)
  const [saving, setSaving] = React.useState(false)
  const [showOff, setShowOff] = React.useState(false)
  const [errorField, setErrorField] = React.useState<string | null>(null)
  const [expanded, setExpanded] = React.useState(false)
  const [addingLots, setAddingLots] = React.useState(false)
  const [openDevs, setOpenDevs] = React.useState<string[]>([])
  const [devNames, setDevNames] = React.useState(lots?.developments ?? [])
  // Lots were saved while the sheet stays open on its result: refresh the list only when it closes (switching the card's layout earlier would remount the sheet and reset it).
  const lotsDirty = React.useRef(false)
  const saveBusy = React.useRef(false)

  // The header's Add lots saved lots: reload the list (a hook, so it sits above the early return below).
  useLotsChanged(() => { void reloadAfterLots(false) }) // the header's sheet refreshes the page itself

  const activeFields = propertyFields.filter((d) => d.active)
  const mode = propertiesDisplayMode({ ready, properties, hasPropertyFields: activeFields.length > 0, canEdit })
  // A builder page with its chip never vanishes (read-only viewer, 0-1 plain properties): the chip and the line still show.
  if (mode === 'none' && !builderChip) return null

  const visible = properties.filter((p) => p.active || showOff)
  const offCount = properties.filter((p) => !p.active).length

  function openNew() {
    setErrorField(null)
    setEditing({ id: null, form: { ...EMPTY }, fields: draftFrom(activeFields, {}) })
  }
  function openEdit(p: Property) {
    setErrorField(null)
    setEditing({ id: p.id, form: loadedForm(p), fields: draftFrom(fieldsToShow(propertyFields, 'property', p.custom_fields), p.custom_fields) })
  }

  async function send(url: string, method: string, body: unknown): Promise<Property | null> {
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
    const data = (res ? await res.json().catch(() => ({})) : {}) as { property?: Property; error?: string }
    if (!res || !res.ok || !data.property) {
      toast.error(data.error || 'Could not save')
      return null
    }
    return data.property
  }

  // A double tap on Add must not post twice (the second would answer 409 "already on file" and toast an error over a good save).
  async function save() {
    if (saveBusy.current) return
    saveBusy.current = true
    try {
      await saveOnce()
    } finally {
      saveBusy.current = false
    }
  }
  async function saveOnce() {
    if (!editing) return
    const f = editing.form
    const body: Record<string, unknown> = {
      label: f.label, ...(lots ? { community: f.community, lot: f.lot } : {}), address_line1: f.address_line1, address_line2: f.address_line2, city: f.city, state: f.state, zip: f.zip, notes: f.notes,
    }
    Object.assign(body, pinPatch(f))
    if (accessNotes) body.access_notes = f.access_notes
    setSaving(true)
    let saved = editing.id
      ? await send(`/api/properties/${editing.id}`, 'PATCH', body)
      : await send(`/api/customers/${customerId}/properties`, 'POST', body)
    if (saved) {
      const existing = properties.find((p) => p.id === saved!.id)
      const defs = fieldsToShow(propertyFields, 'property', existing?.custom_fields ?? {})
      // A new property sends every field (so required ones are checked); an edit sends only what changed (an untouched
      // value — e.g. a dropdown choice removed since — stays as stored).
      const patch = existing ? patchFrom(defs, editing.fields, draftFrom(defs, existing.custom_fields)) : patchFrom(defs, editing.fields)
      const needed = existing ? Object.keys(patch).length > 0 : defs.some((d) => d.active && (d.required || (patch[d.id] ?? null) !== null))
      if (needed) {
        const r = await saveCustomFieldValues('property', saved.id, patch)
        if ('error' in r) {
          setErrorField(r.fieldId ?? null)
          toast.error(`Address saved. ${r.error}`)
          // Keep the dialog open on the now-existing property so the fields can be fixed.
          const keep = saved
          setProperties((ps) => upsert(ps, keep))
          setEditing((e) => (e ? { ...e, id: keep.id } : e))
          setSaving(false)
          return
        }
        saved = { ...saved, custom_fields: r.values }
      }
      const done = saved
      setProperties((ps) => upsert(ps, done))
      setEditing(null)
      setExpanded(true)
      toast.success(editing.id ? 'Property saved' : 'Property added')
      if (headerOnly || headerAdd) router.refresh() // the header button / count and the card below read the same list
    }
    setSaving(false)
  }

  async function setActive(p: Property, active: boolean) {
    const saved = await send(`/api/properties/${p.id}`, 'PATCH', { active })
    if (saved) {
      setProperties((ps) => upsert(ps, saved))
      toast.success(active ? 'Marked serviced again' : 'Marked no longer serviced')
      if (headerAdd) router.refresh()
    }
  }

  async function reloadAfterLots(refresh = true) {
    const res = await fetch(`/api/customers/${customerId}/properties?all=1`, { cache: 'no-store' }).catch(() => null)
    const data = (res ? await res.json().catch(() => ({})) : {}) as { properties?: Property[] }
    if (data.properties) {
      setProperties(data.properties)
      setDevNames(Array.from(new Map(data.properties.filter((p) => p.community).map((p) => [developmentKey(p.community), p.community as string])).values()).sort())
      setExpanded(true)
      if (refresh) router.refresh() // the header (lot count, Send agreement) and the other cards read the same lots
    }
  }

  const lotsSheet = addingLots && lots ? <AddLotsSheet customerId={customerId} developments={devNames} trades={lots.trades} canCreateJobs={lots.canCreateJobs} onClose={() => { setAddingLots(false); if (lotsDirty.current) { lotsDirty.current = false; void reloadAfterLots() } }} onDone={(finished) => { if (finished) { setAddingLots(false); lotsDirty.current = false; void reloadAfterLots() } else lotsDirty.current = true }} /> : null

  const dialog = editing ? (
    <Dialog open onOpenChange={(open) => !open && !saving && setEditing(null)}>
      <DialogContent title={editing.id ? 'Edit property' : 'Add a property'} description="The address crews and invoices use.">
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          {lots ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_8rem]">
              <DevelopmentPicker value={editing.form.community} developments={devNames} onChange={(v) => setEditing((e) => (e ? { ...e, form: { ...e.form, community: v } } : e))} />
              <TextField label="Lot" value={editing.form.lot} max={PROPERTY_LIMITS.lot} onChange={(v) => setEditing({ ...editing, form: { ...editing.form, lot: v } })} />
            </div>
          ) : null}
          <TextField label="Name (optional)" hint="Main office, Lot 14, Rental on Oak…" value={editing.form.label} max={PROPERTY_LIMITS.label} onChange={(v) => setEditing({ ...editing, form: { ...editing.form, label: v } })} />
          <Field label="Street address *">
            {(p) => (
              <AddressAutocomplete
                {...p}
                value={editing.form.address_line1}
                maxLength={PROPERTY_LIMITS.line}
                autoComplete="address-line1"
                className="text-base"
                onChange={(v) => setEditing((e) => (e ? { ...e, form: { ...e.form, address_line1: v } } : e))}
                onPick={(a) =>
                  setEditing((e) => {
                    if (!e) return e
                    const next = { ...e.form, address_line1: a.line, address_line2: a.unit || e.form.address_line2, city: a.city || e.form.city, state: a.state || e.form.state, zip: a.zip || e.form.zip }
                    return { ...e, form: { ...next, lat: a.lat, lng: a.lng, pin: a.lat !== null && a.lng !== null ? pinKey(next) : '' } }
                  })
                }
              />
            )}
          </Field>
          <TextField label="Address line 2" value={editing.form.address_line2} max={PROPERTY_LIMITS.line} autoComplete="address-line2" onChange={(v) => setEditing({ ...editing, form: { ...editing.form, address_line2: v } })} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_6rem_8rem]">
            <TextField label="City" value={editing.form.city} max={PROPERTY_LIMITS.city} autoComplete="address-level2" onChange={(v) => setEditing({ ...editing, form: { ...editing.form, city: v } })} />
            <TextField label="State" value={editing.form.state} max={PROPERTY_LIMITS.state} autoComplete="address-level1" onChange={(v) => setEditing({ ...editing, form: { ...editing.form, state: v } })} />
            <TextField label="ZIP" value={editing.form.zip} max={PROPERTY_LIMITS.zip} autoComplete="postal-code" inputMode="numeric" onChange={(v) => setEditing({ ...editing, form: { ...editing.form, zip: v } })} />
          </div>
          {accessNotes ? (
            <TextField multiline label="Gate / access notes" hint="Gate code, dogs, where to park. Office and crews see this; door-knocking and call-center roles don’t." value={editing.form.access_notes} max={PROPERTY_LIMITS.access} onChange={(v) => setEditing({ ...editing, form: { ...editing.form, access_notes: v } })} />
          ) : null}
          <TextField multiline label="Notes" value={editing.form.notes} max={PROPERTY_LIMITS.notes} onChange={(v) => setEditing({ ...editing, form: { ...editing.form, notes: v } })} />
          {(() => {
            const existing = editing.id ? properties.find((p) => p.id === editing.id) : null
            const defs = fieldsToShow(propertyFields, 'property', existing?.custom_fields ?? {})
            return defs.length > 0 ? (
              <CustomFieldInputs defs={defs} draft={editing.fields} errorFieldId={errorField} onChange={(id, v) => setEditing({ ...editing, fields: { ...editing.fields, [id]: v } })} />
            ) : null
          })()}
          <DialogFooter className="sticky bottom-0 bg-surface pt-2">
            <Button type="button" variant="secondary" disabled={saving} onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button type="submit" loading={saving} disabled={!editing.form.address_line1.trim()}>
              {editing.id ? 'Save property' : 'Add property'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  ) : null

  const plain = visible.filter((p) => !p.community)
  const groups = Array.from(
    visible
      .filter((p) => p.community)
      .reduce((m, p) => {
        const key = developmentKey(p.community)
        const g = m.get(key) ?? { key, name: p.community as string, items: [] as Property[] }
        g.items.push(p)
        return m.set(key, g)
      }, new Map<string, { key: string; name: string; items: Property[] }>())
      .values()
  ).sort((x, y) => x.name.localeCompare(y.name))

  const renderRow = (p: Property) => {
              const shown = fieldsToShow(propertyFields, 'property', p.custom_fields).filter((d) => p.custom_fields[d.id] !== undefined)
              const lines = propertyRowLines(p)
              return (
                <li key={p.id} className="flex flex-col gap-2 py-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      {lines.lot ? <p className="text-ui-sm font-semibold text-ink">{lines.lot}</p> : null}
                      <p className="break-words text-ui-base font-semibold text-ink">
                        {lines.title} {!p.active ? <Badge>No longer serviced</Badge> : null}
                      </p>
                      {p.label ? <p className="break-words text-ui-base text-ink">{p.address_text}</p> : null}
                    </div>
                    <a href={propertyMapHref(p)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-tap items-center text-ui-sm font-semibold text-brand-800 underline">
                      Map
                    </a>
                  </div>
                  {p.access_notes ? (
                    <p className="whitespace-pre-wrap break-words rounded-ui bg-brand-50 px-3 py-2 text-ui-base text-brand-900">
                      <span className="font-semibold">Access: </span>
                      {p.access_notes}
                    </p>
                  ) : null}
                  {p.notes ? <p className="whitespace-pre-wrap break-words text-ui-base text-ink">{p.notes}</p> : null}
                  {shown.length > 0 ? (
                    <dl className="grid grid-cols-1 gap-x-3 gap-y-1 text-ui-sm text-ink sm:grid-cols-[10rem_1fr]">
                      {shown.map((d) => (
                        <React.Fragment key={d.id}>
                          <dt className="font-semibold">{d.label}</dt>
                          <dd className="break-words">{displayFieldValue(d, p.custom_fields[d.id])}</dd>
                        </React.Fragment>
                      ))}
                    </dl>
                  ) : null}
                  {builder && canMeasure && p.active ? (
                    hasPlaceholderLotAddress(p) ? (
                      <p className="text-ui-sm font-semibold text-ink" data-testid="measure-needs-address">Add the address to measure</p>
                    ) : (
                      <Link href={areaMeasureHref(customerId, p.id, { opportunityId })} className="inline-flex min-h-tap items-center self-start text-ui-sm font-semibold text-brand-800 underline" data-testid="lot-measure">
                        Measure
                      </Link>
                    )
                  ) : null}
                  {builder && measured?.[p.id] ? (
                    canMeasure ? (
                      <Link href={areaMeasureHref(customerId, p.id, { opportunityId, from: measured[p.id].id })} className="inline-flex min-h-tap items-center self-start text-ui-sm font-semibold text-ink underline" data-testid="lot-measured">
                        {measured[p.id].text}
                      </Link>
                    ) : (
                      <p className="text-ui-sm font-semibold text-ink" data-testid="lot-measured">{measured[p.id].text}</p>
                    )
                  ) : null}
                  {canEdit ? (
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="secondary" onClick={() => openEdit(p)}>
                        Edit
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => void setActive(p, !p.active)}>
                        {p.active ? 'No longer serviced' : 'Serviced again'}
                      </Button>
                    </div>
                  ) : null}
                </li>
              )
}

  if (headerOnly) {
    const activeCount = properties.filter((p) => p.active).length
    if (!canEdit && activeCount < 2) return null
    return (
      <>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {canEdit ? (
            <Button type="button" variant="secondary" onClick={openNew} data-phone-more="add-property" className={phoneInMore ? 'max-sm:hidden' : undefined}>
              + Add property
            </Button>
          ) : null}
          {activeCount >= 2 ? (
            <Link href={propertiesHref} className="inline-flex min-h-tap items-center text-ui-sm font-semibold text-brand-800 underline">
              {activeCount} properties
            </Link>
          ) : null}
        </div>
        {dialog}
      </>
    )
  }

  if (mode === 'link' && !expanded && !builder) {
    if (headerAdd && !lots) return null // the header carries the add button
    return (
      <div>
        {canEdit || lots ? (
          <div className="flex flex-wrap gap-x-4">
            {canEdit && !headerAdd ? (
              <Button type="button" variant="ghost" className="px-0 text-brand-800 underline" onClick={openNew}>
                + Add another property
              </Button>
            ) : null}
            {lots ? (
              <Button type="button" variant="secondary" onClick={() => setAddingLots(true)}>
                Add lots
              </Button>
            ) : null}
          </div>
        ) : null}
        {dialog}
        {lotsSheet}
      </div>
    )
  }

  return (
    <Card id="properties" className="scroll-mt-24">
      <CardHeader>
        <div className="flex min-w-0 flex-col gap-1">
          <CardTitle>{builder ? 'Developments & lots' : 'Properties'}</CardTitle>
          {builder && builderChip ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Badge tone="info" data-testid="category-chip">{builderChip}</Badge>
              <p className="text-ui-sm font-semibold text-ink" data-testid="builder-progress">{builderLineOf(properties, !!lots)}</p>
            </div>
          ) : null}
        </div>
        {canEdit && (lots || !headerAdd || builder) && !(builder && hideAddLots) ? (
          <div className="flex flex-wrap gap-2">
            {lots && !hideAddLots ? (
              <Button size="sm" variant={builder ? 'primary' : 'secondary'} onClick={() => setAddingLots(true)}>
                Add lots
              </Button>
            ) : null}
            {headerAdd || builder ? null : (
              <Button size="sm" variant="primary" onClick={openNew}>
                + Add property
              </Button>
            )}
          </div>
        ) : null}
      </CardHeader>
      <CardContent>
        {visible.length === 0 ? (
          <p className="text-ui-base text-ink">{builder ? (lots ? 'No lots yet. Tap Add lots to start.' : 'No lots yet.') : 'No properties yet.'}</p>
        ) : (
          <>
            {plain.length > 0 ? <ul className="divide-y divide-surface-line">{plain.map(renderRow)}</ul> : null}
            {groups.map((g) => {
              const open = openDevs.includes(g.key)
              return (
                <div key={g.key} className="border-t border-surface-line py-3 first:border-t-0" data-testid="development-group">
                  {builder ? (
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        {lots?.canOpenBoard ? (
                          <Link href={developmentBoardHref(customerId, g.name)} className="flex min-h-[56px] items-center gap-1 break-words text-ui-base font-bold text-ink" data-testid="development-board-link">
                            <span className="min-w-0">{g.name} · {lotsText(g.items.filter((x) => x.active).length)}</span>
                            <span aria-hidden className="text-brand-800">›</span>
                          </Link>
                        ) : (
                          <p className="flex min-h-[56px] items-center break-words text-ui-base font-bold text-ink" data-testid="development-title">{g.name} · {lotsText(g.items.filter((x) => x.active).length)}</p>
                        )}
                        {lots ? <AgreementLine status={lots.agreements?.[g.key] ?? AGREEMENT_NEEDED} sendHref={lots.canSendAgreement ? developmentAgreementHref(customerId, g.name) : null} development={g.name} /> : null}
                      </div>
                      <button
                        type="button"
                        aria-label={open ? 'Hide lots' : 'Show lots'}
                        aria-expanded={open}
                        onClick={() => setOpenDevs((c) => (open ? c.filter((k) => k !== g.key) : [...c, g.key]))}
                        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-ui border border-surface-line bg-surface text-ink"
                        data-testid="development-toggle"
                      >
                        <svg aria-hidden viewBox="0 0 20 20" className={`h-5 w-5 fill-none stroke-current transition-transform ${open ? 'rotate-180' : ''}`} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 8l5 5 5-5" /></svg>
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-ui-base font-semibold text-ink">
                        {g.name} · {lotsText(g.items.length)}
                      </p>
                      <Button size="sm" variant="secondary" onClick={() => setOpenDevs((c) => (open ? c.filter((k) => k !== g.key) : [...c, g.key]))}>
                        {open ? 'Hide lots' : 'Show lots'}
                      </Button>
                    </div>
                  )}
                  {open ? <ul className="mt-2 divide-y divide-surface-line">{g.items.map(renderRow)}</ul> : null}
                </div>
              )
            })}
          </>
        )}
        {offCount > 0 ? (
          <Button type="button" variant="ghost" className="mt-2 px-0 underline" onClick={() => setShowOff((v) => !v)}>
            {showOff ? 'Hide properties no longer serviced' : `Show properties no longer serviced (${offCount})`}
          </Button>
        ) : null}
      </CardContent>
      {dialog}
      {lotsSheet}
    </Card>
  )
}

const lotsText = (n: number) => `${n} lot${n === 1 ? '' : 's'}`

function upsert(list: Property[], p: Property): Property[] {
  return list.some((x) => x.id === p.id) ? list.map((x) => (x.id === p.id ? p : x)) : [...list, p]
}

function TextField({
  label,
  hint,
  value,
  max,
  onChange,
  multiline,
  autoComplete,
  inputMode,
}: {
  label: string
  hint?: string
  value: string
  max: number
  onChange: (v: string) => void
  multiline?: boolean
  autoComplete?: string
  inputMode?: React.HTMLAttributes<HTMLInputElement>['inputMode']
}) {
  return (
    <Field label={label} hint={hint}>
      {(p) =>
        multiline ? (
          <Textarea {...p} value={value} maxLength={max} onChange={(e) => onChange(e.target.value)} className="text-base" />
        ) : (
          <Input {...p} value={value} maxLength={max} autoComplete={autoComplete} inputMode={inputMode} onChange={(e) => onChange(e.target.value)} className="text-base" />
        )
      }
    </Field>
  )
}
