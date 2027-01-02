'use client'

/** The written parts of a report: cover, summary page, guide pages. All closed until tapped. */
import { useState, type ReactNode } from 'react'
import AddressAutocomplete from '@/components/AddressAutocomplete'
import { Button, Card } from '@/components/ui'
import type { ReportDoc } from '@/lib/inspection-report/types'

const input = 'w-full rounded-ui border border-gray-400 bg-white p-2.5 text-base text-ink'

function Fold({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <Card>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex min-h-tap w-full items-center justify-between gap-3 px-4 py-3 text-left">
        <span>
          <span className="look-card-title block text-ui-section font-semibold text-ink">{title}</span>
          <span className="block text-ui-sm text-ink">{note}</span>
        </span>
        <span aria-hidden="true" className="text-ui-lg text-ink">
          {open ? '▴' : '▾'}
        </span>
      </button>
      {open ? <div className="space-y-3 px-4 pb-4">{children}</div> : null}
    </Card>
  )
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-ui-sm font-semibold text-ink">{label}</span>
      {children}
    </label>
  )
}

export default function ReportDetails({ doc, update, photoDate }: { doc: ReportDoc; update: (fn: (d: ReportDoc) => ReportDoc) => void; photoDate: string | null }) {
  const cover = (patch: Partial<ReportDoc['cover']>) => update((d) => ({ ...d, cover: { ...d.cover, ...patch } }))
  const summary = (patch: Partial<ReportDoc['summary']>) => update((d) => ({ ...d, summary: { ...d.summary, ...patch } }))
  const block = (id: string, patch: { heading?: string; body?: string }) => update((d) => ({ ...d, summary: { ...d.summary, blocks: d.summary.blocks.map((x) => (x.id === id ? { ...x, ...patch } : x)) } }))
  const request = (id: string, patch: { subhead?: string; body?: string }) => update((d) => ({ ...d, summary: { ...d.summary, requestItems: d.summary.requestItems.map((x) => (x.id === id ? { ...x, ...patch } : x)) } }))
  const field = (id: string, patch: { label?: string; value?: string }) => update((d) => ({ ...d, cover: { ...d.cover, infoFields: d.cover.infoFields.map((x) => (x.id === id ? { ...x, ...patch } : x)) } }))
  const date = doc.cover.infoFields.find((f) => /inspection date/i.test(f.label))
  const filled = doc.cover.infoFields.filter((f) => f.value.trim()).length

  return (
    <>
      {/* one tap for the date the camera recorded; never filled in by itself */}
      {date && !date.value.trim() && photoDate ? (
        <Button variant="secondary" className="w-full !whitespace-normal py-2" onClick={() => field(date.id, { value: photoDate })}>
          Inspection date: use {photoDate} (from the photos)
        </Button>
      ) : null}
      <Fold title="Cover page" note={`${filled} of ${doc.cover.infoFields.length} details filled in`}>
        <Labelled label="Title">
          <textarea rows={2} value={doc.cover.title} onChange={(e) => cover({ title: e.target.value })} className={input} />
        </Labelled>
        <Labelled label="Subtitle (blank = not printed)">
          <input value={doc.cover.subtitle} onChange={(e) => cover({ subtitle: e.target.value })} className={input} />
        </Labelled>
        <Labelled label="Property address">
          <AddressAutocomplete mode="full" autoComplete="street-address" value={doc.propertyAddressHeader} onChange={(v) => update((d) => ({ ...d, propertyAddressHeader: v }))} className={input} />
        </Labelled>
        {doc.cover.infoFields.map((f) => (
          <div key={f.id} className="flex gap-2">
            <input aria-label="Detail name" value={f.label} onChange={(e) => field(f.id, { label: e.target.value })} className={`${input} !w-2/5`} />
            <input aria-label={f.label} value={f.value} onChange={(e) => field(f.id, { value: e.target.value })} className={`${input} min-w-0 flex-1`} placeholder="Blank = hidden" />
          </div>
        ))}
        <Button variant="secondary" size="sm" onClick={() => cover({ infoFields: [...doc.cover.infoFields, { id: crypto.randomUUID(), label: 'New Field', value: '' }] })}>
          Add a detail
        </Button>
        <Labelled label="Note at the bottom of the cover">
          <textarea rows={2} value={doc.cover.note} onChange={(e) => cover({ note: e.target.value })} className={input} />
        </Labelled>
      </Fold>

      <Fold title="Summary page" note={doc.summary.include ? 'In the PDF' : 'Left out'}>
        <label className="flex min-h-tap items-center gap-2 text-ui-base font-semibold text-ink">
          <input type="checkbox" checked={doc.summary.include} onChange={(e) => summary({ include: e.target.checked })} className="h-5 w-5" />
          Include the summary page
        </label>
        <Labelled label="Page title">
          <input value={doc.summary.title} onChange={(e) => summary({ title: e.target.value })} className={input} />
        </Labelled>
        <Labelled label="Top bar words">
          <input value={doc.summary.headerLabel} onChange={(e) => summary({ headerLabel: e.target.value })} className={input} />
        </Labelled>
        {doc.summary.blocks.map((b) => (
          <div key={b.id} className="space-y-1 rounded-ui border border-surface-line p-2">
            <input aria-label="Heading" value={b.heading} onChange={(e) => block(b.id, { heading: e.target.value })} className={`${input} font-semibold`} placeholder="Heading" />
            <textarea aria-label="Words" rows={3} value={b.body} onChange={(e) => block(b.id, { body: e.target.value })} className={input} placeholder="Your words (blank = not printed)" />
          </div>
        ))}
        <Labelled label="Request box title">
          <input value={doc.summary.requestTitle} onChange={(e) => summary({ requestTitle: e.target.value })} className={input} placeholder="Blank = no title" />
        </Labelled>
        {doc.summary.requestItems.map((it) => (
          <div key={it.id} className="space-y-1 rounded-ui border border-surface-line p-2">
            <input aria-label="Request heading" value={it.subhead} onChange={(e) => request(it.id, { subhead: e.target.value })} className={`${input} font-semibold`} placeholder="Request heading" />
            <textarea aria-label="Request words" rows={3} value={it.body} onChange={(e) => request(it.id, { body: e.target.value })} className={input} placeholder="Your words (blank = not printed)" />
          </div>
        ))}
      </Fold>

      <Card>
        <label className="flex min-h-tap items-center gap-3 px-4 py-3">
          <input type="checkbox" checked={doc.guide?.include !== false} onChange={(e) => update((d) => ({ ...d, guide: { include: e.target.checked } }))} className="h-5 w-5" />
          <span>
            <span className="look-card-title block text-ui-section font-semibold text-ink">Homeowner&apos;s guide</span> {/* roofing-ok: this is the roof inspection report */}
            <span className="block text-ui-sm text-ink">Two pages at the end (NC homeowner rights). Turn off for an insurance packet.</span> {/* roofing-ok: this is the roof inspection report */}
          </span>
        </label>
      </Card>
    </>
  )
}
