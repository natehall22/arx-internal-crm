'use client'

/** One permit: its details, the permit office's inspections, its files, and (only when asked) its fee as a job cost. Drawn by JobPermitsCard. */
import { useEffect, useId, useRef, useState } from 'react'

import { Badge, StatusPill } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Field, Input, Select, Textarea } from '@/components/ui/field'
import { FileDropZone } from '@/components/ui/file-drop-zone'
import { Segmented } from '@/components/ui/segmented'
import { PanelActions, PanelCard, SidePanel, useSidePanelDirty } from '@/components/ui/side-panel'
import { toast } from '@/components/ui/toast'
import { newRequestKey } from '@/lib/client/request-key'
import { formatMoney } from '@/lib/format'
import { uploadJobDocument } from '@/lib/job-document-upload'
import { failedNotes, failedWithoutReinspection, permitBadge, permitName, waitingForResult, PERMIT_INSPECTION_TYPES, PERMIT_STATUS_LABELS, PERMIT_STATUSES, PERMIT_TYPES, type JobPermit, type JobPermitsPayload, type PermitInspection, type PermitInspectionResult, type PermitStatus } from '@/lib/job-permits'
import { ymdLabel } from '@/lib/ymd-label'

type Data = Extract<JobPermitsPayload, { ready: true }>
type Values = { permit_type: string; permit_number: string; status: PermitStatus; pulled_by: string; fee: string; applied_on: string; issued_on: string; expires_on: string; note: string }

const valuesOf = (p: JobPermit | null): Values => ({
  permit_type: p?.type ?? '', permit_number: p?.number ?? '', status: p?.status ?? 'pending', pulled_by: p?.pulledBy ?? '', fee: p?.fee == null ? '' : String(p.fee),
  applied_on: p?.appliedOn ?? '', issued_on: p?.issuedOn ?? '', expires_on: p?.expiresOn ?? '', note: p?.note ?? '',
})
const VALUE_KEYS = Object.keys(valuesOf(null)) as Array<keyof Values>

async function send(url: string, method: 'POST' | 'PATCH', body: unknown): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (res.ok) return data
    toast.error(typeof data.error === 'string' ? data.error : 'Could not save. Try again.')
  } catch {
    toast.error('No connection. Try again.')
  }
  return null
}

/** One save at a time, from the first tap: a second tap before the screen redraws does nothing. */
function useOneAtATime() {
  const running = useRef(false)
  const [busy, setBusy] = useState(false)
  const run = async (fn: () => Promise<void>) => {
    if (running.current) return
    running.current = true
    setBusy(true)
    try {
      await fn()
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  return { busy, run }
}

export default function JobPermitPanel({ jobId, permit, data, readOnly, onClose, onAdopted, onChanged, onCostAdded }: { jobId: string; /** null = a new permit. */ permit: JobPermit | null; data: Data; readOnly: boolean; onClose: () => void; /** The job's old permit became a row and has an id now. */ onAdopted: (id: string) => void; onChanged: () => Promise<void>; onCostAdded?: () => void }) {
  const url = `/api/ops/jobs/${jobId}/permits`
  const id = useRef(permit?.id ?? null)
  const locked = readOnly || !!permit?.removed
  const { busy, run } = useOneAtATime()

  /** The permit's id; the job's old permit is made a row first. */
  const permitId = async (): Promise<string | null> => {
    if (id.current) return id.current
    const saved = await send(url, 'PATCH', { permitId: null })
    if (!saved) return null
    id.current = String(saved.permitId)
    onAdopted(id.current)
    return id.current
  }

  /** Only when asked: this permit's fee, or one re-inspection's, becomes a job cost. */
  const addFee = (inspectionId: string | null) => run(async () => {
    const pid = await permitId()
    const done = pid ? await send(`${url}/cost`, 'POST', { permitId: pid, ...(inspectionId ? { inspectionId } : {}) }) : null
    if (!done) return
    toast.success(done.added ? 'Fee added to job costs' : 'The fee was already in job costs')
    onCostAdded?.()
    await onChanged()
  })

  const remove = (removed: boolean) => run(async () => {
    if (removed && !(await confirmDialog({ title: `Remove this ${permitName(permit?.type ?? '').toLowerCase()}?`, description: `It stops counting on the job. You can put it back.${[permit, ...(permit?.inspections ?? [])].some((x) => x?.inCosts) ? ' Its fee stays in the job’s costs.' : ''}`, confirmLabel: 'Remove', destructive: true }))) return
    const pid = await permitId()
    if (!pid || !(await send(url, 'PATCH', { permitId: pid, removed }))) return
    toast.success(removed ? 'Permit removed' : 'Permit put back')
    await onChanged()
    if (removed) onClose()
  })

  // A failed permit inspection with no re-inspection date, or one with no result, is what the person came for: it goes above the details.
  const failedFirst = !!permit && !locked && (failedWithoutReinspection(permit.inspections).length > 0 || waitingForResult(permit.inspections, data.todayYmd).length > 0)
  const inspections = permit ? <Inspections permit={permit} data={data} locked={locked} permitId={permitId} url={`${url}/inspections`} onChanged={onChanged} addFee={addFee} /> : null

  // The same badge as the row: the problem when there is one. The permit's own status is in the form.
  const badge = permit ? permitBadge(permit, data.todayYmd) : null

  return (
    <SidePanel
      open
      onClose={onClose}
      title={permit ? `${permitName(permit.type)}${permit.number ? ` #${permit.number}` : ''}` : 'Add a permit'}
      status={permit ? (permit.removed || !badge ? <Badge>Removed</Badge> : <Badge tone={badge.tone}>{badge.label}</Badge>) : null}
    >
      {failedFirst ? <div className="mb-5">{inspections}</div> : null}
      <PermitForm
        permit={permit}
        locked={locked}
        canSeeMoney={data.canSeeMoney}
        submit={async (changes, key) => {
          if (!permit) {
            if (!(await send(url, 'POST', { ...changes, key }))) return false
            toast.success('Permit added')
            await onChanged()
            onClose()
            return true
          }
          const saved = await send(url, 'PATCH', { permitId: id.current, ...changes })
          if (!saved) return false
          if (!id.current) {
            id.current = String(saved.permitId)
            onAdopted(id.current)
          }
          toast.success('Saved')
          await onChanged()
          return true
        }}
        feeAction={(feeIsSaved) => (permit && feeIsSaved ? <FeeInCosts fee={permit.fee} cost={permit} canAdd={data.canAddCost && !permit.removed} onAdd={() => addFee(null)} /> : null)}
      />

      {permit ? (
        <div className="mt-5 flex flex-col gap-4">
          {failedFirst ? null : inspections}
          <Files jobId={jobId} permit={permit} locked={locked} permitId={permitId} url={url} onChanged={onChanged} />
          {!readOnly ? (
            permit.removed
              ? <Button variant="secondary" loading={busy} className="self-start" onClick={() => void remove(false)}>Put this permit back</Button>
              : <Button variant="ghost" loading={busy} className="self-start !text-danger" onClick={() => void remove(true)}>Remove permit</Button>
          ) : null}
        </div>
      ) : null}
    </SidePanel>
  )
}

/** A fee and the job's costs: a button to add it once, then the amount that is there. The cost itself is changed on the Money tab. */
function FeeInCosts({ fee, cost, canAdd, onAdd }: { fee: number | null; cost: { inCosts: boolean; costAmount: number | null }; canAdd: boolean; onAdd: () => Promise<void> }) {
  const { busy, run } = useOneAtATime()
  if (cost.inCosts) {
    if (cost.costAmount === null) return null
    const changed = cost.costAmount !== (fee ?? 0)
    return <p className="break-words text-ui-base font-semibold text-ink">{formatMoney(cost.costAmount)} in job costs{changed ? `, but the fee is now ${fee ? formatMoney(fee) : 'blank'}. Change the cost on the Money tab.` : ''}</p>
  }
  if (!fee || !canAdd) return null
  return <Button type="button" variant="secondary" size="sm" loading={busy} className="mr-2 mt-1 self-start" onClick={() => void run(onAdd)}>Add {formatMoney(fee)} to job costs</Button>
}

function PermitForm({ permit, locked, canSeeMoney, submit, feeAction }: { permit: JobPermit | null; locked: boolean; canSeeMoney: boolean; /** Only what changed. True = saved. */ submit: (changes: Partial<Values>, key: string) => Promise<boolean>; feeAction: (feeIsSaved: boolean) => React.ReactNode }) {
  // What the form was opened with: only a field this person changed is sent, so somebody else's change to another field stays.
  const [base, setBase] = useState(() => valuesOf(permit))
  const [v, setV] = useState(base)
  const key = useRef(newRequestKey())
  const { busy, run } = useOneAtATime()
  const kinds = useId()
  const changedKeys = VALUE_KEYS.filter((k) => v[k] !== base[k])
  const dirty = changedKeys.length > 0
  useSidePanelDirty(dirty)
  const set = <K extends keyof Values>(k: K) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }))
  const wrongOrder = v.issued_on && v.expires_on && v.expires_on < v.issued_on ? 'This is before the day it was issued' : null
  const ready = !!v.permit_type.trim() && !wrongOrder && (permit ? dirty : true)

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        if (!ready || locked) return
        void run(async () => {
          const sent = v
          const changes = Object.fromEntries((permit ? changedKeys : VALUE_KEYS.filter((k) => k !== 'fee' || canSeeMoney)).map((k) => [k, sent[k]])) as Partial<Values>
          if (await submit(changes, key.current)) setBase(sent)
        })
      }}
    >
      <fieldset disabled={locked} className="flex min-w-0 flex-col gap-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Kind">{(f) => <><Input {...f} list={kinds} value={v.permit_type} onChange={set('permit_type')} maxLength={60} placeholder="Building, electrical…" autoComplete="off" /><datalist id={kinds}>{PERMIT_TYPES.map((t) => <option key={t} value={t} />)}</datalist></>}</Field>
          <Field label="Permit number">{(f) => <Input {...f} value={v.permit_number} onChange={set('permit_number')} maxLength={80} autoComplete="off" />}</Field>
        </div>
        <Field label="Status">{(f) => <Select {...f} value={v.status} onChange={(e) => setV((x) => ({ ...x, status: e.target.value as PermitStatus }))}>{PERMIT_STATUSES.map((k) => <option key={k} value={k}>{PERMIT_STATUS_LABELS[k]}</option>)}</Select>}</Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Applied">{(f) => <Input {...f} type="date" value={v.applied_on} onChange={set('applied_on')} />}</Field>
          <Field label="Issued">{(f) => <Input {...f} type="date" value={v.issued_on} onChange={set('issued_on')} />}</Field>
          <Field label="Expires" error={wrongOrder}>{(f) => <Input {...f} type="date" value={v.expires_on} onChange={set('expires_on')} />}</Field>
          {canSeeMoney ? <Field label="Fee">{(f) => <Input {...f} inputMode="decimal" value={v.fee} onChange={set('fee')} placeholder="0.00" autoComplete="off" />}</Field> : null}
        </div>
        {canSeeMoney ? feeAction(v.fee === base.fee) : null}
        <Field label="Who pulled it">{(f) => <Input {...f} value={v.pulled_by} onChange={set('pulled_by')} maxLength={120} placeholder="Us, the electrician, the owner…" autoComplete="off" />}</Field>
        <Field label="Note">{(f) => <Textarea {...f} value={v.note} onChange={set('note')} maxLength={2000} className="min-h-[4rem]" />}</Field>
      </fieldset>
      {!locked && (dirty || !permit) ? (
        <PanelActions cancel={permit ? () => setV(base) : true}>
          <Button type="submit" loading={busy} disabled={!ready}>{permit ? 'Save' : 'Add permit'}</Button>
        </PanelActions>
      ) : null}
    </form>
  )
}

type Editing = { mode: 'new' } | { mode: 'again'; of: PermitInspection } | { mode: 'edit' | 'result'; it: PermitInspection }

function Inspections({ permit, data, locked, permitId, url, onChanged, addFee }: { permit: JobPermit; data: Data; locked: boolean; permitId: () => Promise<string | null>; url: string; onChanged: () => Promise<void>; addFee: (inspectionId: string) => Promise<void> }) {
  const [editing, setEditing] = useState<Editing | null>(null)
  const toFix = new Set(failedWithoutReinspection(permit.inspections).map((i) => i.id))
  const stageName = (id: string | null) => data.stages.find((s) => s.id === id)?.name
  const form = (e: Editing) => (
    <InspectionForm
      key={e.mode === 'new' ? 'new' : `${e.mode}-${e.mode === 'again' ? e.of.id : e.it.id}`}
      editing={e}
      data={data}
      onCancel={() => setEditing(null)}
      submit={async (body) => {
        const pid = await permitId()
        if (!pid) return false
        if (!(await send(url, 'it' in e ? 'PATCH' : 'POST', { permitId: pid, ...('it' in e ? { inspectionId: e.it.id } : {}), ...(e.mode === 'again' ? { reinspection_of: e.of.id } : {}), ...body }))) return false
        toast.success(body.removed ? 'Permit inspection removed' : e.mode === 'again' ? 'Re-inspection date set' : 'Saved')
        setEditing(null)
        await onChanged()
        return true
      }}
    />
  )
  return (
    <PanelCard title="Permit inspections">
      {permit.inspections.length === 0 && !editing ? <p className="text-ui-base text-ink">None yet.</p> : null}
      <ul className="divide-y divide-surface-line">
        {permit.inspections.map((i) => (
          <li key={i.id} className="py-2">
            {editing && 'it' in editing && editing.it.id === i.id ? form(editing) : (
              <>
                <button type="button" disabled={locked} onClick={() => setEditing({ mode: 'edit', it: i })} className="flex min-h-[44px] w-full items-center gap-3 text-left text-ink enabled:hover:bg-inset">
                  <span className="min-w-0 flex-1">
                    <span className="block break-words font-semibold">{i.type}{i.reinspectionOf ? ' (again)' : ''}</span>
                    <span className="block break-words text-ui-sm">{[ymdLabel(i.date, { weekday: true }), stageName(i.stageId), i.fee ? `Fee ${formatMoney(i.fee)}` : null, i.note].filter(Boolean).join(' · ')}</span>
                  </span>
                  <StatusPill domain="permit_inspection" value={i.result} />
                </button>
                {toFix.has(i.id) ? failedNotes(permit, i, data.stages, data.todayYmd).map((n) => <p key={n} className="break-words text-ui-base font-semibold text-ink">{n}</p>) : null}
                {toFix.has(i.id) && !locked ? (
                  editing?.mode === 'again' && editing.of.id === i.id ? form(editing) : <Button size="sm" className="mr-2 mt-1" onClick={() => setEditing({ mode: 'again', of: i })}>Set re-inspection date</Button>
                ) : null}
                <FeeInCosts fee={i.fee} cost={i} canAdd={data.canAddCost && !locked} onAdd={() => addFee(i.id)} />
                {i.result === 'scheduled' && !locked ? <Button variant="secondary" size="sm" className="mr-2 mt-1" onClick={() => setEditing({ mode: 'result', it: i })}>Add result</Button> : null}
              </>
            )}
          </li>
        ))}
      </ul>
      {locked ? null : editing?.mode === 'new' ? form(editing) : <Button variant="secondary" size="sm" className="self-start" onClick={() => setEditing({ mode: 'new' })}>Add permit inspection</Button>}
    </PanelCard>
  )
}

/**
 * One permit inspection's form, asking only what its step needs. `again`: the day, a fee and a note (the kind and stage come from the failed
 * one). `result`: passed or failed. `edit`: everything but the result, which a failed one keeps for good. `new`: all of it.
 */
function InspectionForm({ editing, data, onCancel, submit }: { editing: Editing; data: Data; onCancel: () => void; submit: (body: Record<string, unknown>) => Promise<boolean> }) {
  const { mode } = editing
  const it = 'it' in editing ? editing.it : null
  const [base] = useState(() => ({ inspection_type: it?.type ?? '', inspection_date: it?.date ?? '', result: (it?.result ?? 'scheduled') as PermitInspectionResult, note: it?.note ?? '', reinspection_fee: it?.fee == null ? '' : String(it.fee), stage_id: it?.stageId ?? '' }))
  const [v, setV] = useState(base)
  const key = useRef(newRequestKey())
  const { busy, run } = useOneAtATime()
  const kinds = useId()
  const top = useRef<HTMLFormElement>(null)
  // Braces matter: newer browsers answer scrollIntoView with a promise, and an effect may only return a cleanup.
  useEffect(() => { top.current?.scrollIntoView?.({ block: 'nearest' }) }, [])
  const keys = (Object.keys(base) as Array<keyof typeof base>).filter((k) => v[k] !== base[k])
  useSidePanelDirty(keys.length > 0)
  const set = (k: keyof typeof base) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }))
  const full = mode === 'new' || mode === 'edit'
  const asks: Record<keyof typeof base, boolean> = {
    inspection_type: full,
    inspection_date: mode !== 'result',
    result: mode === 'new' || mode === 'result' || it?.result === 'passed',
    stage_id: full && data.stages.length > 0,
    reinspection_fee: data.canSeeMoney && (mode === 'again' || (full && (!!it?.reinspectionOf || v.result === 'failed' || base.reinspection_fee !== ''))),
    note: true,
  }
  const ready = mode === 'result' ? v.result !== 'scheduled' : !!v.inspection_date && (mode === 'again' || !!v.inspection_type.trim()) && (mode !== 'edit' || keys.length > 0)
  const send = () => run(async () => {
    const sent = it ? keys : (Object.keys(asks) as Array<keyof typeof base>).filter((k) => asks[k])
    await submit({ ...Object.fromEntries(sent.map((k) => [k, v[k]])), ...(it ? {} : { key: key.current }) })
  })
  return (
    <form ref={top} className="mt-1 flex flex-col gap-3 rounded-box bg-inset p-3" onSubmit={(e) => { e.preventDefault(); if (ready) void send() }}>
      {asks.result ? <Segmented label="Result" value={v.result} onChange={(result) => setV((x) => ({ ...x, result }))} items={[...(mode === 'result' ? [] : [{ value: 'scheduled' as const, label: 'Not yet' }]), { value: 'passed', label: 'Passed' }, { value: 'failed', label: 'Failed' }]} className="w-full" /> : null}
      <div className="grid grid-cols-2 gap-3 empty:hidden">
        {asks.inspection_type ? <Field label="Permit inspection">{(f) => <><Input {...f} list={kinds} value={v.inspection_type} onChange={set('inspection_type')} maxLength={80} placeholder="Framing, final…" autoComplete="off" /><datalist id={kinds}>{PERMIT_INSPECTION_TYPES.map((t) => <option key={t} value={t} />)}</datalist></>}</Field> : null}
        {asks.inspection_date ? <Field label="Day">{(f) => <Input {...f} type="date" value={v.inspection_date} onChange={set('inspection_date')} />}</Field> : null}
        {asks.stage_id ? <Field label="Schedule stage">{(f) => <Select {...f} value={v.stage_id} onChange={set('stage_id')}><option value="">None</option>{data.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>}</Field> : null}
        {asks.reinspection_fee ? <Field label="Re-inspection fee">{(f) => <Input {...f} inputMode="decimal" value={v.reinspection_fee} onChange={set('reinspection_fee')} placeholder="0.00" autoComplete="off" />}</Field> : null}
      </div>
      <Field label="Note">{(f) => <Input {...f} value={v.note} onChange={set('note')} maxLength={2000} autoComplete="off" />}</Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" loading={busy} disabled={!ready}>{mode === 'again' ? 'Set re-inspection date' : mode === 'result' ? 'Save result' : 'Save'}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        {mode === 'edit' ? (
          <Button type="button" size="sm" variant="ghost" className="ml-auto !text-danger" disabled={busy} onClick={() => void run(async () => {
            if (await confirmDialog({ title: 'Remove this permit inspection?', description: `Only for one entered by mistake. The job’s Activity keeps a line about it.${it?.inCosts ? ' Its fee stays in the job’s costs.' : ''}`, confirmLabel: 'Remove', destructive: true })) await submit({ removed: true })
          })}>Remove</Button>
        ) : null}
      </div>
    </form>
  )
}

function Files({ jobId, permit, locked, permitId, url, onChanged }: { jobId: string; permit: JobPermit; locked: boolean; permitId: () => Promise<string | null>; url: string; onChanged: () => Promise<void> }) {
  const { busy, run } = useOneAtATime()
  const add = (files: File[]) => run(async () => {
    const pid = await permitId()
    if (!pid) return
    for (const file of files) {
      try {
        // A permit is paperwork: sent at full size, filed under the job's Files as a permit.
        const documentId = await uploadJobDocument(jobId, file, { category: 'permit', title: file.name.replace(/\.[^.]+$/, '') || file.name })
        if (!(await send(url, 'PATCH', { permitId: pid, add_document: documentId }))) break
      } catch (error) {
        toast.error(`${file.name}: ${error instanceof Error ? error.message : 'could not upload'}`)
      }
    }
    await onChanged()
  })
  return (
    <PanelCard title="Files">
      {permit.files.length ? (
        <ul className="divide-y divide-surface-line">
          {permit.files.map((f) => (
            <li key={f.id} className="flex items-center gap-2">
              <a href={`/api/ops/jobs/${jobId}/documents/${f.id}/download`} target="_blank" rel="noreferrer" className="flex min-h-[44px] min-w-0 flex-1 items-center break-words font-medium text-ink underline underline-offset-2">{f.name}{f.replaced ? ' (older version)' : ''}</a>
              {!locked ? <Button variant="ghost" size="sm" disabled={busy} aria-label={`Take ${f.name} off this permit`} onClick={() => void run(async () => { const pid = await permitId(); if (pid && (await send(url, 'PATCH', { permitId: pid, remove_document: f.id }))) await onChanged() })}>Take off</Button> : null}
            </li>
          ))}
        </ul>
      ) : locked ? <p className="text-ui-base text-ink">None.</p> : null}
      {!locked ? <FileDropZone compact disabled={busy} onFiles={(files) => void add(files)} label={busy ? 'Working…' : 'Drop files here or tap to choose'} /> : null}
    </PanelCard>
  )
}
