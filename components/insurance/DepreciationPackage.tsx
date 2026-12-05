'use client'

import { useState } from 'react'

type Preview = {
  to: string | null
  subject: string
  text: string
  attachments: { kind: string; name: string }[]
  blockers: string[]
  warnings: string[]
  fingerprint: string
  alreadySentAt: string | null
  mayHaveGone?: boolean
}

const btn = 'min-h-[44px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 disabled:bg-gray-100 disabled:text-gray-600 disabled:border-gray-300'
const field = 'min-h-[44px] w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-base text-gray-900'

/**
 * Depreciation recovery package. Nothing is sent from here until the person has looked at the preview and taps Send; the
 * preview's fingerprint goes with the send so a changed document means "look again".
 */
export default function DepreciationPackage({
  jobId,
  canEdit,
  adjusterEmail,
  sentAt,
  sentTo,
  followUpDue,
  daysSince,
  version,
  onChanged,
}: {
  jobId: string
  canEdit: boolean
  adjusterEmail: string | null
  sentAt: string | null
  sentTo: string | null
  followUpDue: boolean
  daysSince: number
  version: string | null
  onChanged: () => void | Promise<void>
}) {
  const [email, setEmail] = useState(adjusterEmail ?? '')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [confirmResend, setConfirmResend] = useState(false)

  async function patch(p: Record<string, unknown>, okText: string) {
    setBusy('patch')
    setMsg(null)
    const res = await fetch(`/api/ops/jobs/${jobId}/claim`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...p, version: version ?? undefined }) }).catch(() => null)
    const d = res ? ((await res.json().catch(() => ({}))) as { error?: string }) : null
    setBusy(null)
    if (!res?.ok) { setMsg({ ok: false, text: d?.error || 'Could not save' }); return false }
    setMsg({ ok: true, text: okText })
    await onChanged()
    return true
  }

  async function review() {
    setBusy('preview')
    setMsg(null)
    const res = await fetch(`/api/ops/jobs/${jobId}/claim/package`).catch(() => null)
    const d = res ? ((await res.json().catch(() => ({}))) as { error?: string; preview?: Preview }) : null
    setBusy(null)
    if (!res?.ok || !d?.preview) { setMsg({ ok: false, text: d?.error || 'Could not build the package' }); return }
    setPreview(d.preview)
    setConfirmResend(false)
  }

  async function send() {
    if (!preview) return
    setBusy('send')
    setMsg(null)
    const res = await fetch(`/api/ops/jobs/${jobId}/claim/package`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fingerprint: preview.fingerprint, resend: confirmResend }) }).catch(() => null)
    const d = res ? ((await res.json().catch(() => ({}))) as { error?: string; to?: string; warning?: string }) : null
    setBusy(null)
    if (!res?.ok) {
      setMsg({ ok: false, text: d?.error || 'Could not send' })
      if (res?.status === 409) setPreview(null)
      return
    }
    setMsg({ ok: !d?.warning, text: d?.warning ? d.warning : `Sent to ${d?.to}.` })
    setPreview(null)
    await onChanged()
  }

  const emailChanged = email.trim().toLowerCase() !== (adjusterEmail ?? '')

  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold text-gray-900">Depreciation package</h3>
      {sentAt ? (
        <p className="text-sm text-gray-900">
          Sent{sentTo ? ` to ${sentTo}` : ''} {daysSince === 0 ? 'today' : `${daysSince} day${daysSince === 1 ? '' : 's'} ago`}.
          {followUpDue ? ' A follow-up is due.' : ''}
        </p>
      ) : (
        // roofing-ok: insurance-gated
        <p className="text-sm text-gray-700">Not sent. It emails the certificate of completion, the final invoice and the final photos to the adjuster.</p>
      )}
      {canEdit ? (
        <>
          <label className="flex flex-col gap-1 text-sm text-gray-900">
            {/* roofing-ok: insurance-gated */}
            Adjuster email
            <input type="email" inputMode="email" className={field} value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            {emailChanged ? <button className={btn} disabled={busy === 'patch'} onClick={() => void patch({ adjusterEmail: email.trim() === '' ? null : email.trim() }, 'Email saved.')}>Save email</button> : null}
            <button className={btn} disabled={busy === 'preview' || emailChanged} onClick={() => void review()}>Review package</button>
            {sentAt && followUpDue ? <button className={btn} disabled={busy === 'patch'} onClick={() => void patch({ followedUp: true }, 'Follow-up noted.')}>I followed up</button> : null}
          </div>
        </>
      ) : null}
      {msg ? <p className={`text-sm ${msg.ok ? 'text-green-900' : 'text-red-800'}`} role="status">{msg.text}</p> : null}
      {preview ? (
        <div className="flex flex-col gap-2 rounded-lg border border-gray-300 bg-gray-50 p-3 text-sm text-gray-900">
          <p><span className="font-medium">To:</span> {preview.to ?? 'no email'}</p>
          <p><span className="font-medium">Subject:</span> {preview.subject}</p>
          <pre className="whitespace-pre-wrap break-words font-sans text-sm text-gray-900">{preview.text}</pre>
          <p className="font-medium">Attached</p>
          <ul className="list-disc pl-5">
            {preview.attachments.map((a, i) => <li key={`${a.name}-${i}`}>{a.name}</li>)}
          </ul>
          {preview.warnings.map((w) => <p key={w} className="text-amber-900">{w}</p>)}
          {preview.blockers.map((w) => <p key={w} className="text-red-800">{w}</p>)}
          {preview.alreadySentAt || preview.mayHaveGone ? (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="h-5 w-5" checked={confirmResend} onChange={(e) => setConfirmResend(e.target.checked)} />
              {preview.mayHaveGone ? 'An earlier send may have gone out. Send it again.' : 'This was already sent. Send it again.'}
            </label>
          ) : null}
          <button className={btn} disabled={busy === 'send' || preview.blockers.length > 0 || ((!!preview.alreadySentAt || !!preview.mayHaveGone) && !confirmResend)} onClick={() => void send()}>
            {/* roofing-ok: insurance-gated */}
            {busy === 'send' ? 'Sending…' : 'Send to the adjuster'}
          </button>
        </div>
      ) : null}
    </section>
  )
}
