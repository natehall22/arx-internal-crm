'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import EmailLink from '@/components/EmailLink'
import PhoneLink from '@/components/PhoneLink'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui'
import { logFileEvent } from '@/lib/customer-file/events'

type Field = 'phone' | 'email'

/**
 * Phone and email on the file: the value is a selectable tel:/mailto: link (PhoneLink / EmailLink); the pencil button beside it opens the editor, type, Save. It writes through the one customer writer
 * (PATCH /api/customers/<id>, partial body) so the same permission, category-scope and QuickBooks rules apply. Without
 * `canEdit` there is no pencil (the server refuses the write anyway).
 */
export default function ContactLine({ customerId, phone, email, canEdit }: { customerId: string; phone: string | null; email: string | null; canEdit: boolean }) {
  const router = useRouter()
  const [editing, setEditing] = useState<Field | null>(null)
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const current: Record<Field, string | null> = { phone, email }

  function start(f: Field) {
    setValue(current[f] ?? '')
    setError(null)
    setEditing(f)
  }
  async function save() {
    if (!editing) return
    const v = value.trim()
    if (editing === 'email' && v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return setError('That email does not look right')
    setSaving(true)
    try {
      const res = await fetch(`/api/customers/${customerId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [editing]: v }) })
      if (!res.ok) return setError((await res.json().catch(() => ({}))).error || 'Could not save')
      logFileEvent('quick_action', editing === 'phone' ? 'edit_phone' : 'edit_email')
      toast.success('Saved')
      setEditing(null)
      router.refresh()
    } catch {
      setError('Could not save')
    } finally {
      setSaving(false)
    }
  }

  const row = (f: Field, label: string) => {
    if (editing === f) {
      return (
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor={`contact-${f}`}>{label}</label>
          <input
            id={`contact-${f}`}
            autoFocus
            type={f === 'phone' ? 'tel' : 'email'}
            inputMode={f === 'phone' ? 'tel' : 'email'}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void save(); if (e.key === 'Escape') setEditing(null) }}
            className="min-h-tap w-full max-w-xs rounded-ui border border-surface-line bg-surface px-3 text-base text-ink"
          />
          <Button size="sm" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
        </div>
      )
    }
    const text = current[f]
    const shown = text ? (
      f === 'phone' ? <PhoneLink value={text} className="inline-flex min-h-tap items-center font-medium text-brand-800 underline-offset-2 hover:underline" /> : <EmailLink value={text} className="inline-flex min-h-tap items-center break-all font-medium text-brand-800 underline-offset-2 hover:underline" />
    ) : canEdit ? (
      <span className="font-medium text-ink-muted">{`Add ${label.toLowerCase()}`}</span>
    ) : null
    if (!shown) return null
    return (
      <span className="inline-flex flex-wrap items-center gap-x-2 text-ui-base text-ink">
        <span className="text-ink-muted">{label}</span>
        {shown}
        {canEdit ? (
          <button type="button" onClick={() => start(f)} aria-label={`Edit ${label.toLowerCase()}`} className="inline-flex min-h-tap min-w-tap items-center justify-center rounded-ui text-ink hover:bg-surface-subtle">
            <span aria-hidden="true">✎</span>
          </button>
        ) : null}
      </span>
    )
  }

  return (
    <div className="flex flex-col gap-x-6 sm:flex-row sm:flex-wrap sm:items-center" data-testid="contact-line">
      {row('phone', 'Phone')}
      {row('email', 'Email')}
      {error ? <p role="alert" className="text-ui-sm font-semibold text-danger">{error}</p> : null}
    </div>
  )
}
