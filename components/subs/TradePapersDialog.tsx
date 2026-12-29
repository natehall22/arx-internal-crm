'use client'

import * as React from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/field'
import { FileDropZone } from '@/components/ui/file-drop-zone'
import { toast } from '@/components/ui/toast'
import { alertClass, statusClass } from '@/lib/color-code'
import { formatDate } from '@/lib/format'
import { uploadToSignedUrl } from '@/lib/supabase/client'
import { PAPER_ACCEPT, PAPER_KINDS, PAPER_LABEL, PAPER_MAX_BYTES, paperState, paperWords, type PaperKind, type PapersRow, type PaperState } from '@/lib/trade-papers'

export const PAPER_PILL: Readonly<Record<PaperState, string>> = {
  ok: alertClass('success').pill,
  soon: alertClass('warning').pill,
  expired: alertClass('problem').pill,
  missing: statusClass('cancelled').pill,
}

const DATE_OF = { insurance: 'insurance_expiry', workers_comp: 'workers_comp_expiry', license: 'license_expiry' } as const
type Form = { insurance_expiry: string; workers_comp_expiry: string; license_expiry: string; license_number: string; w9_on_file: boolean }
const formOf = (r: PapersRow): Form => ({ insurance_expiry: r.insurance_expiry ?? '', workers_comp_expiry: r.workers_comp_expiry ?? '', license_expiry: r.license_expiry ?? '', license_number: r.license_number ?? '', w9_on_file: r.w9_on_file })

async function call(url: string, method: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(url, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).catch(() => null)
  const data = ((await res?.json().catch(() => null)) ?? {}) as Record<string, unknown>
  if (!res?.ok) throw new Error(typeof data.error === 'string' ? data.error : 'That did not save. Try again.')
  return data
}

/** One trade partner's papers: the dates, the license, the W-9 mark and a copy of each. Files save as they are added; dates on Save. */
export default function TradePapersDialog({ row, today, onClose, onChanged }: { row: PapersRow; today: string; onClose: () => void; onChanged: () => Promise<unknown> }) {
  const [form, setForm] = React.useState<Form>(() => formOf(row))
  const [saving, setSaving] = React.useState(false)
  const [uploading, setUploading] = React.useState<PaperKind | null>(null)
  /** On a phone the four papers are one line each; one opens at a time. A computer shows them all. */
  const [opened, setOpened] = React.useState<PaperKind | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const base = `/api/admin/subs/${row.id}/papers`
  const saved = formOf(row)
  const changed = (Object.keys(form) as Array<keyof Form>).filter((k) => form[k] !== saved[k])
  const gate = React.useRef(false)

  // A W-9 that was just uploaded (or taken off) moves its own check on the server: follow it, keep what is being typed.
  const w9 = React.useRef(row.w9_on_file)
  React.useEffect(() => {
    if (w9.current === row.w9_on_file) return
    w9.current = row.w9_on_file
    setForm((f) => ({ ...f, w9_on_file: row.w9_on_file }))
  }, [row.w9_on_file])

  const run = async (fn: () => Promise<void>) => {
    if (gate.current) return
    gate.current = true
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not save. Try again.')
    } finally {
      gate.current = false
      setSaving(false)
      setUploading(null)
    }
  }

  const save = () =>
    run(async () => {
      const cleared = PAPER_KINDS.filter((k): k is keyof typeof DATE_OF => k !== 'w9' && changed.includes(DATE_OF[k]) && !form[DATE_OF[k]])
      if (cleared.length && !(await confirmDialog({ title: `Clear the ${cleared.map((k) => `${PAPER_LABEL[k].toLowerCase()} date (${formatDate(saved[DATE_OF[k]])})`).join(' and the ')}?`, confirmLabel: 'Clear it', cancelLabel: 'Keep it', destructive: true }))) return
      setSaving(true)
      await call(base, 'PATCH', Object.fromEntries(changed.map((k) => [k, form[k] === '' ? null : form[k]])))
      toast.success('Saved')
      await onChanged()
      onClose()
    })

  const upload = (kind: PaperKind, file: File) =>
    run(async () => {
      if (file.size > PAPER_MAX_BYTES) throw new Error('That file is over 20 MB. Pick a smaller one.')
      setUploading(kind)
      const slot = await call(base, 'POST', { kind, filename: file.name, size: file.size })
      const { error: sent } = await uploadToSignedUrl(String(slot.bucket), String(slot.storagePath), String(slot.token), file, { contentType: file.type || 'application/octet-stream' })
      if (sent) throw new Error('The upload did not go through. Try again.')
      try {
        await call(base, 'POST', { paperId: slot.paperId })
      } finally {
        await onChanged()
      }
      toast.success(`${PAPER_LABEL[kind]} added`)
    })

  const remove = (id: string, filename: string) =>
    run(async () => {
      if (!(await confirmDialog({ title: `Take ${filename} off the list?`, confirmLabel: 'Take it off', destructive: true }))) return
      try {
        await call(`${base}/${id}`, 'DELETE')
      } finally {
        await onChanged()
      }
    })

  const close = async () => {
    if (saving || uploading) return
    if (changed.length && !(await confirmDialog({ title: 'Close without saving the dates?', confirmLabel: 'Close', cancelLabel: 'Keep editing' }))) return
    onClose()
  }

  return (
    <Dialog open onOpenChange={(o) => !o && void close()}>
      <DialogContent title={`Papers · ${row.name}`} description="A paper is good through the day it expires." showClose titleClassName="min-w-0 break-words" data-testid="trade-papers">
        <ul className="flex flex-col divide-y divide-surface-line">
          {PAPER_KINDS.map((kind) => {
            const column = kind === 'w9' ? null : DATE_OF[kind]
            const date = column ? form[column] : ''
            const state: PaperState = column ? paperState(date || null, today) : form.w9_on_file ? 'ok' : 'missing'
            const files = row.files.filter((f) => f.kind === kind)
            // A license is not asked of every trade: blank says nothing.
            const words = column ? (kind === 'license' && !date ? null : paperWords(date || null, today)) : form.w9_on_file ? 'On file' : 'Not on file'
            return (
              <li key={kind} className="flex flex-col gap-2 py-3 first:pt-0 max-sm:py-1" data-paper={kind}>
                <div className="flex flex-wrap items-center justify-between gap-2 max-sm:hidden">
                  <h3 className="text-ui-base font-semibold text-ink">{PAPER_LABEL[kind]}</h3>
                  {words ? <Badge className={PAPER_PILL[state]}>{words}</Badge> : null}
                </div>
                <button type="button" aria-expanded={opened === kind} onClick={() => setOpened(opened === kind ? null : kind)} className="flex min-h-tap w-full flex-wrap items-center justify-between gap-x-2 text-left text-ink sm:hidden">
                  <span className="text-ui-base font-semibold">{PAPER_LABEL[kind]}</span>
                  <span className="flex items-center gap-2">
                    {words ? <Badge className={PAPER_PILL[state]}>{words}</Badge> : <span className="text-ui-sm">{form.license_number || 'None'}</span>}
                    <span aria-hidden="true" className="w-4 text-center text-ui-lg">{opened === kind ? '−' : '+'}</span>
                  </span>
                </button>
                <div className={`flex flex-col gap-2 ${opened === kind ? '' : 'max-sm:hidden'}`}>
                {kind === 'license' ? <Field label="License number">{(p) => <Input {...p} value={form.license_number} maxLength={80} autoComplete="off" onChange={(e) => setForm({ ...form, license_number: e.target.value })} />}</Field> : null}
                {/* The date (or the W-9 check) and the copy share a line on a computer. */}
                <div className="grid grid-cols-1 items-end gap-2 sm:grid-cols-2">
                  {column ? (
                    <Field label="Expires">{(p) => <Input {...p} type="date" aria-label={`${PAPER_LABEL[kind]} expires`} value={date} onChange={(e) => setForm({ ...form, [column]: e.target.value })} />}</Field>
                  ) : (
                    <label className="flex min-h-tap items-center gap-3 text-ui-base text-ink">
                      <Checkbox checked={form.w9_on_file} onChange={(e) => setForm({ ...form, w9_on_file: e.target.checked })} />
                      W-9 on file
                    </label>
                  )}
                  <FileDropZone compact multiple={false} accept={PAPER_ACCEPT} disabled={uploading !== null || saving} label={uploading === kind ? 'Uploading…' : files.length ? (kind === 'w9' ? 'Upload a new one' : 'Upload renewal') : 'Drop a copy or tap'} onFiles={(f) => void upload(kind, f[0])} />
                </div>
                {files.map((f, i) => (
                  <div key={f.id ?? i} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 text-ui-sm text-ink">
                      {f.id ? (
                        <a href={`${base}/${f.id}`} target="_blank" rel="noreferrer" className="flex min-h-tap items-center break-all text-ui-base font-semibold text-ink underline">{f.filename}</a>
                      ) : (
                        <span className="block break-all text-ui-base font-semibold">{f.filename}</span>
                      )}
                      <span className="block">{`Added ${formatDate(f.created_at)}${f.by ? ` by ${f.by}` : ''}`}</span>
                    </span>
                    {f.id ? <Button variant="ghost" size="sm" onClick={() => void remove(f.id as string, f.filename)} aria-label={`Take off ${f.filename}`}>Remove</Button> : null}
                  </div>
                ))}
                </div>
              </li>
            )
          })}
        </ul>
        <div className="sticky bottom-[calc(-1.25rem-env(safe-area-inset-bottom))] -mx-1 flex flex-col gap-2 bg-surface px-1 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-2 sm:-bottom-5 sm:pb-3">
          {error ? <p role="alert" className="text-ui-base font-semibold text-danger">{error}</p> : null}
          <Button className="w-full" onClick={() => void save()} disabled={!changed.length || uploading !== null} loading={saving}>{saving ? 'Saving…' : 'Save'}</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
