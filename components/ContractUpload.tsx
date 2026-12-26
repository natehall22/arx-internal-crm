'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'

import EmptyRow from '@/components/opportunities/EmptyRow'
import { SaleCreditFields, saleCreditBody, useSaleCredit } from '@/components/quotes/SaleCreditFields'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/field'
import { FileDropZone } from '@/components/ui/file-drop-zone'
import { CONTRACT_FILE_ACCEPT, contractFileExtension, MAX_CONTRACT_FILE_BYTES, UPLOAD_SPOT } from '@/lib/contracts/contract-file-types'
import { uploadToSignedUrl } from '@/lib/supabase/client'

type Answer = { ok: boolean; code?: string; error?: string; message?: string; projectId?: string | null; suggestedTax?: number; countsFrom?: string }

/** Sends the picked file straight to storage once, then the answers; a second try with the same file does not send it again. */
function useContractSend(opportunityId: string) {
  const sent = useRef<{ file: File; path: string } | null>(null)
  const base = `/api/opportunities/${opportunityId}/contract`
  const json = async (url: string, method: string, body: unknown) => {
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    return { ...data, ok: res.ok } as Record<string, unknown> & { ok: boolean }
  }
  return async (method: 'POST' | 'PATCH', file: File | null, body: Record<string, unknown>): Promise<Answer> => {
    try {
      if (file && sent.current?.file !== file) {
        if (!contractFileExtension(file.name)) return { ok: false, error: 'Choose a PDF, Word file or photo of the signed contract.' }
        if (file.size > MAX_CONTRACT_FILE_BYTES) return { ok: false, error: 'That file is over 50 MB. Scan it again at a lower quality, or save it as a smaller PDF.' }
        const slot = await json(`${base}/upload`, 'POST', { filename: file.name })
        if (!slot.ok) return { ok: false, error: String(slot.error || 'Could not start the upload. Please try again.') }
        const { error } = await uploadToSignedUrl(String(slot.bucket), String(slot.path), String(slot.token), file, { contentType: String(slot.contentType) })
        if (error) return { ok: false, error: 'The file did not upload. Check your signal and try again.' }
        sent.current = { file, path: String(slot.path) }
      }
      const res = (await json(base, method, { ...body, ...(file ? { upload_path: sent.current?.path, file_name: file.name } : {}) })) as unknown as Answer
      if (res.code === 'file_refused') sent.current = null
      return res.ok ? res : { ...res, error: res.error || 'The contract could not be saved. Please try again.' }
    } catch {
      return { ok: false, error: 'No connection. Your answers are still here; try again.' }
    }
  }
}

function Picker({ file, setFile, disabled, label }: { file: File | null; setFile: (f: File | null) => void; disabled: boolean; label: string }) {
  return (
    <FileDropZone accept={CONTRACT_FILE_ACCEPT} multiple={false} disabled={disabled} label={file ? `${file.name} (tap to change)` : label} hint="PDF, Word or photo, up to 50 MB"
      className="[&_button]:break-words [&_span]:max-w-full" onFiles={(files) => setFile(files[0] ?? null)} />
  )
}

function PriceField({ price, setPrice, disabled }: { price: string; setPrice: (v: string) => void; disabled: boolean }) {
  return (
    <label className="block text-ui-base font-semibold text-ink">
      Contract price
      <Input type="number" inputMode="decimal" min="0" step="0.01" placeholder="0.00" value={price} disabled={disabled} onChange={(e) => setPrice(e.target.value)} className="mt-1 font-normal sm:max-w-xs" />
      <span className="mt-1 block text-ui-sm font-normal text-ink">The full amount on the signed contract.</span>
    </label>
  )
}

type Tax = { asked: boolean; has: '' | 'no' | 'yes'; amount: string }
const NO_TAX: Tax = { asked: false, has: '', amount: '' }
const taxBody = (t: Tax) => (!t.asked || !t.has ? undefined : t.has === 'no' ? 0 : t.amount)
/** The server asks only when no quote or setting answers it; its best guess is filled in for a yes. */
const taxAsked = (t: Tax, a: Answer): Tax => ({ ...t, asked: true, amount: t.amount || (a.suggestedTax ? a.suggestedTax.toFixed(2) : '') })

function TaxQuestion({ tax, setTax, disabled }: { tax: Tax; setTax: (t: Tax) => void; disabled: boolean }) {
  if (!tax.asked) return null
  return (
    <fieldset className="space-y-2 text-ui-base text-ink">
      <legend className="font-semibold">Does this price include sales tax?</legend>
      <div className="flex gap-6">
        {(['no', 'yes'] as const).map((v) => (
          <label key={v} className="flex min-h-tap items-center gap-2">
            <input type="radio" name="contract-tax" className="h-5 w-5" checked={tax.has === v} disabled={disabled} onChange={() => setTax({ ...tax, has: v })} />
            {v === 'no' ? 'No' : 'Yes'}
          </label>
        ))}
      </div>
      {tax.has === 'yes' && (
        <label className="block font-semibold">
          Sales tax in the price
          <Input type="number" inputMode="decimal" min="0" step="0.01" placeholder="0.00" value={tax.amount} disabled={disabled} onChange={(e) => setTax({ ...tax, amount: e.target.value })} className="mt-1 font-normal sm:max-w-xs" />
          <span className="mt-1 block text-ui-sm font-normal">In dollars. Commission is never paid on sales tax.</span>
        </label>
      )}
    </fieldset>
  )
}

function Outcome({ error, done }: { error: string | null; done: string | null }) {
  return (
    <>
      {error && <p role="alert" className="text-ui-base font-semibold text-danger">{error}</p>}
      {done && <p role="status" className="text-ui-base font-semibold text-ink">{done}</p>}
    </>
  )
}

interface ContractUploadProps {
  opportunityId: string
  /** The accepted quote's price, when there is one. */
  defaultPrice?: number | null
  /** The contract is saved but its job was never made: offer to finish, not to upload again. */
  unfinished?: boolean
  /** A signed contract is already on the deal, waiting for its price or credit to be confirmed. */
  waitingFile?: string | null
  /** Today on the company's calendar (YYYY-MM-DD). */
  today: string
  /** The Customer File: with nothing waiting or unfinished, one row until the person opens it. */
  compact?: boolean
}

export default function ContractUpload({ opportunityId, defaultPrice = null, unfinished = false, waitingFile = null, today, compact = false }: ContractUploadProps) {
  const router = useRouter()
  const send = useContractSend(opportunityId)
  const credit = useSaleCredit(unfinished ? null : opportunityId)
  const [file, setFile] = useState<File | null>(null)
  const [price, setPrice] = useState(defaultPrice && defaultPrice > 0 ? String(defaultPrice) : '')
  const [tax, setTax] = useState<Tax>(NO_TAX)
  const [signedOn, setSignedOn] = useState(today)
  const [saving, setSaving] = useState(false)
  // The contract was saved but the job was not: the next tap finishes it without the file.
  const [finishing, setFinishing] = useState(unfinished)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const off = saving || !!done

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (off) return
    setError(null)
    if (!finishing) {
      if (!file && !waitingFile) return setError('Choose the signed contract first.')
      if (!signedOn) return setError('Pick the date the contract was signed.')
      if (signedOn > today) return setError('The date signed cannot be in the future.')
      if (tax.asked && (!tax.has || (tax.has === 'yes' && !(Number(tax.amount) > 0)))) return setError('Say whether the price includes sales tax, and how much.')
    }
    setSaving(true)
    const res = await send('POST', finishing ? null : file, finishing ? {} : { price, sales_tax: taxBody(tax), signed_on: signedOn, sale_credit: credit.credit ? saleCreditBody(credit.credit) : null })
    setSaving(false)
    if (!res.ok) {
      if (res.code === 'not_finished') setFinishing(true)
      if (res.code === 'tax_needed') setTax((t) => taxAsked(t, res))
      setError(res.error ?? null)
      return
    }
    setDone(`${res.message || 'Contract uploaded.'}${res.countsFrom ? ` The pay week it was signed in is already approved, so the sale counts from ${res.countsFrom}.` : ''}`)
    setTimeout(() => (res.projectId ? router.push(`/projects/${res.projectId}`) : router.refresh()), res.countsFrom ? 5000 : 1500)
  }

  const form = (
    <form onSubmit={handleSubmit} noValidate className="space-y-4">
      {!finishing && (
        <>
          <Picker file={file} setFile={setFile} disabled={off} label={waitingFile ? 'Use a different file instead' : 'Drop the signed contract here or tap to choose'} />
          <PriceField price={price} setPrice={(v) => { setPrice(v); setTax(NO_TAX) }} disabled={off} />
          <TaxQuestion tax={tax} setTax={setTax} disabled={off} />
          <label className="block text-ui-base font-semibold text-ink">
            Date signed
            <Input type="date" value={signedOn} max={today} disabled={off} onChange={(e) => setSignedOn(e.target.value)} className="mt-1 font-normal sm:max-w-xs" />
          </label>
          <SaleCreditFields state={credit} disabled={off} />
        </>
      )}
      <Outcome error={error} done={done} />
      {/* The unfinished row is the file's one job to do: it keeps the gold fill the file takes off other buttons (globals.css `.file-lead`). */}
      <Button type="submit" size="lg" loading={saving} disabled={!!done} className={finishing || waitingFile ? 'file-lead w-full sm:w-auto' : 'w-full sm:w-auto'}>
        {saving ? 'Saving…' : finishing || waitingFile ? 'Create the job' : 'Upload and create job'}
      </Button>
    </form>
  )
  // One row only while there is nothing on the deal yet: a saved file (waiting, or without its job) must never read "None yet".
  if (compact && !finishing && !waitingFile) {
    return (
      <div data-testid="contract-upload">
        <EmptyRow title="Signed contract" open="Upload">
          <p className="mb-4 text-ui-base text-ink">Signed on paper or somewhere else? Upload it here to win the deal and create the job.</p>
          {form}
        </EmptyRow>
      </div>
    )
  }
  return (
    <Card className="mb-6 scroll-mt-20" data-testid="contract-upload" data-fix={finishing || waitingFile ? UPLOAD_SPOT : undefined}>
      <CardHeader className="block">
        <CardTitle>Signed contract</CardTitle>
        <CardDescription className="mt-1 break-words text-ink">
          {finishing
            ? 'The contract is saved, but its job was not created yet.'
            : waitingFile
              ? `${waitingFile} is saved on this deal. Confirm the price and who gets credit to create the job. A price that is not the quote’s total needs an admin, owner or office person.`
              : 'Signed on paper or somewhere else? Upload it here to win the deal and create the job.'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {form}
      </CardContent>
    </Card>
  )
}

/**
 * The deal is already sold: add a page or a paper copy (filed only, no second sale), and for an uploaded contract let an admin or
 * owner put a wrong price or file right.
 */
export function ContractFiles({ opportunityId, recordedPrice = null, canCorrect = false }: { opportunityId: string; recordedPrice?: number | null; canCorrect?: boolean }) {
  const router = useRouter()
  const send = useContractSend(opportunityId)
  const [file, setFile] = useState<File | null>(null)
  const [fixing, setFixing] = useState(false)
  const [price, setPrice] = useState(recordedPrice ? String(recordedPrice) : '')
  const [tax, setTax] = useState<Tax>(NO_TAX)
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (saving) return
    setError(null)
    setDone(null)
    if (!fixing && !file) return setError('Choose the file first.')
    if (fixing && !reason.trim()) return setError('Say why this is being corrected.')
    setSaving(true)
    const res = fixing ? await send('PATCH', file, { price, sales_tax: taxBody(tax), reason }) : await send('POST', file, { file_only: true })
    setSaving(false)
    if (!res.ok) {
      if (res.code === 'tax_needed') setTax((t) => taxAsked(t, res))
      return setError(res.error ?? null)
    }
    setDone(res.message ?? 'Saved.')
    setFile(null)
    setFixing(false)
    setTax(NO_TAX)
    setReason('')
    router.refresh()
  }

  return (
    <Card className="mb-6" data-testid="contract-files">
      <CardHeader className="block">
        <CardTitle>{fixing ? 'Correct the signed contract' : 'Add a paper copy or another page'}</CardTitle>
        <CardDescription className="mt-1 text-ink">
          {fixing ? 'The old file stays on the deal. The price can change until a payment, invoice or commission has moved on the job.' : 'It is filed on this deal. The sale, the job and the price do not change.'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} noValidate className="space-y-4">
          <Picker file={file} setFile={setFile} disabled={saving} label={fixing ? 'Replace the file (optional)' : 'Drop the file here or tap to choose'} />
          {fixing && (
            <>
              <PriceField price={price} setPrice={(v) => { setPrice(v); setTax(NO_TAX) }} disabled={saving} />
              <TaxQuestion tax={tax} setTax={setTax} disabled={saving} />
              <label className="block text-ui-base font-semibold text-ink">
                Why
                <Input value={reason} maxLength={400} disabled={saving} placeholder="Typed one zero too many" onChange={(e) => setReason(e.target.value)} className="mt-1 font-normal" />
              </label>
            </>
          )}
          <Outcome error={error} done={done} />
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button type="submit" size="lg" loading={saving} className="w-full sm:w-auto">{saving ? 'Saving…' : fixing ? 'Save the correction' : 'Add file'}</Button>
            {canCorrect && (
              <Button type="button" size="lg" variant="secondary" disabled={saving} className="w-full sm:w-auto" onClick={() => { setFixing(!fixing); setError(null) }}>
                {fixing ? 'Cancel' : 'Correct the price or file'}
              </Button>
            )}
          </div>
        </form>
      </CardContent>
    </Card>
  )
}
