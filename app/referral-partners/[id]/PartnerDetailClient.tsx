'use client'

import RemindButton from '@/components/reminders/RemindButton'
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'

import TouchButtons from '@/components/referral-partners/TouchButtons'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import {
  assignedToLabel,
  formatOpensIn,
  partnerTypeLabel,
  type PartnerListItem,
} from '@/lib/referral-partners'
import { OwnerBadge } from '../ReferralPartnersClient'
import PhoneLink from '@/components/PhoneLink'
import EmailLink from '@/components/EmailLink'
import { MessageSquare, Phone } from 'lucide-react'
import { cn } from '@/lib/cn'
import { telHref } from '@/lib/format'

type Detail = {
  partner: PartnerListItem
  can_work: boolean
  can_manage: boolean
  touches: Array<{ id: string; type: string; body: string; created_at: string; user: { full_name: string | null } | null }>
  assignment_log: Array<{
    id: string
    created_at: string
    reason: string
    to_status: string
    to_user: { full_name: string | null } | null
    by: { full_name: string | null } | null
  }>
  referred_count: number
  jobs_sold: number
  /** 0 (placeholder) when revenue_hidden: the viewer lacks reports:financials. */
  revenue_sold: number
  revenue_hidden?: boolean
}

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
const dateFmt = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })

export default function PartnerDetailClient({
  partnerId,
  types,
  reps,
}: {
  partnerId: string
  types: Array<{ id: string; name: string }>
  reps: Array<{ id: string; full_name: string | null }>
}) {
  const [detail, setDetail] = useState<Detail | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/referral-partners/${partnerId}`)
      if (res.status === 404) return setError('Partner not found')
      if (!res.ok) throw new Error()
      setDetail(await res.json())
      setError(null)
    } catch {
      setError('Could not load this partner. Check your connection.')
    }
  }, [partnerId])

  useEffect(() => {
    void load()
  }, [load])

  if (error) {
    return (
      <div className="mx-auto max-w-3xl px-3 py-6 sm:px-6">
        <p className="rounded-lg bg-red-50 p-3 text-sm font-medium text-red-900">{error}</p>
        <Link href="/referral-partners" className="mt-3 inline-block text-sm font-semibold text-brand-800">
          ← Referral Partners
        </Link>
      </div>
    )
  }
  if (!detail) {
    return (
      <div className="mx-auto max-w-3xl px-3 py-6 sm:px-6">
        <div className="h-40 animate-pulse rounded-lg bg-gray-200" />
      </div>
    )
  }

  const { partner } = detail
  const opens = formatOpensIn(partner.days_until_open)

  return (
    <PageShell nav={false}>
      <PageHeader
        title={partner.name}
        subtitle={[partner.company, partnerTypeLabel(partner)].filter(Boolean).join(' · ')}
        back={{ href: '/referral-partners', label: 'Referral Partners' }}
        meta={<OwnerBadge partner={partner} />}
        className="pb-0"
      />

      {partner.status === 'open' && (
        <p className="rounded-card border border-amber-300 bg-amber-50 p-4 text-ui-base text-[#2c2c2a]">This partner is open. Ask an admin to assign it.</p>
      )}

      {/* What the person came to do: reach them, then say that they did. Their details sit beside it. */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-4">
          {detail.can_work && partner.status === 'assigned' ? (
            <Card className="p-4">
              <ContactButtons phone={partner.phone} />
              <p className="mb-2 mt-3 text-ui-sm font-semibold">Already did it? Log it</p>
              <TouchButtons partnerId={partner.id} onLogged={() => void load()} />
            </Card>
          ) : (
            <ContactButtons phone={partner.phone} />
          )}
        </div>
          <Card className="p-4">
            <h2 className="mb-1 text-ui-lg font-semibold">Contact</h2>
            <div className="flex flex-wrap gap-x-4 text-ui-base">
              {partner.phone && <PhoneLink value={partner.phone} className="inline-flex min-h-tap items-center font-semibold underline" />}
              {partner.email && <EmailLink value={partner.email} className="inline-flex min-h-tap items-center break-all font-semibold underline" />}
            </div>
            {partner.notes && <p className="mt-2 whitespace-pre-wrap text-ui-base">{partner.notes}</p>}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <RemindButton target={{ partnerId: partner.id }} />
              {detail.can_work && <EditSection detail={detail} types={types} onSaved={() => void load()} />}
            </div>
          </Card>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Fact label="Last touched" value={partner.status === 'assigned' || partner.status === 'open' ? dateFmt(partner.last_touched_at) : '—'} />
        <Fact label="Opens up" value={partner.status === 'company_relationship' ? 'Never' : (opens ?? '—').replace('Opens ', '')} />
        <Fact label="Jobs sold" value={detail.revenue_hidden ? String(detail.jobs_sold) : `${detail.jobs_sold} · ${money.format(detail.revenue_sold)}`} />
        <Fact label="Referred in total" value={String(detail.referred_count)} />
      </div>

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        {/* Second on a wide screen, so history fills the left side; first on a phone, as before. */}
        <div className="flex min-w-0 flex-col gap-4 lg:order-2">
          {detail.can_manage && <ManageSection detail={detail} reps={reps} onDone={() => void load()} />}
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <Card className="p-4">
            <h2 className="mb-2 text-ui-lg font-semibold">Touch history</h2>
            {detail.touches.length === 0 ? (
              <p className="text-ui-base">No touches logged yet.</p>
            ) : (
              <ul className="divide-y divide-surface-line">
                {detail.touches.map((t) => (
                  <li key={t.id} className="py-2 text-ui-base">
                    <span className="font-semibold">{t.body}</span>{' '}
                    <span>
                      · {t.user?.full_name ?? 'Someone'} · {dateFmt(t.created_at)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {detail.assignment_log.length > 0 && (
            <Card className="p-4">
              <h2 className="mb-2 text-ui-lg font-semibold">Assignment history</h2>
              <ul className="divide-y divide-surface-line">
                {detail.assignment_log.map((l) => (
                  <li key={l.id} className="py-2 text-ui-base">
                    <span className="font-semibold">
                      {l.to_status === 'assigned'
                        ? `Assigned to ${l.to_user?.full_name ?? 'unknown'}`
                        : l.to_status === 'open'
                          ? 'Opened up'
                          : 'Company Relationship'}
                    </span>{' '}
                    <span>
                      · {l.reason}
                      {l.by?.full_name ? ` · ${l.by.full_name}` : ''} · {dateFmt(l.created_at)}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </PageShell>
  )
}

/** Call and Text in one tap. Nothing without a dialable number (the server only sends the phone to people who may see it). */
function ContactButtons({ phone }: { phone: string | null }) {
  const href = telHref(phone)
  if (!href) return null
  return (
    <div className="flex shrink-0 gap-2">
      <a href={href} draggable={false} className={cn(buttonVariants({ variant: 'primary' }), 'flex-1 lg:flex-none')}>
        <Phone aria-hidden className="mr-2 h-4 w-4" />Call
      </a>
      <a href={href.replace(/^tel:/, 'sms:')} draggable={false} className={cn(buttonVariants({ variant: 'secondary' }), 'flex-1 lg:flex-none')}>
        <MessageSquare aria-hidden className="mr-2 h-4 w-4" />Text
      </a>
    </div>
  )
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <Card className="px-4 py-3">
      <p className="text-ui-sm font-medium">{label}</p>
      <p className="text-ui-lg font-semibold tabular-nums">{value}</p>
    </Card>
  )
}

async function postAssignment(partnerId: string, body: Record<string, unknown>) {
  const res = await fetch(`/api/referral-partners/${partnerId}/assignment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error || 'Could not save')
}

function EditSection({
  detail,
  types,
  onSaved,
}: {
  detail: Detail
  types: Array<{ id: string; name: string }>
  onSaved: () => void
}) {
  const p = detail.partner
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState({
    name: p.name,
    phone: p.phone ?? '',
    company: p.company ?? '',
    email: p.email ?? '',
    notes: p.notes ?? '',
    type_id: p.type_id,
    other_type_text: p.other_type_text ?? '',
  })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const input = 'mt-1 min-h-tap w-full rounded-lg border border-gray-300 px-3 py-2 text-base text-[#2c2c2a]'
  const isOther = types.find((t) => t.id === form.type_id)?.name.toLowerCase() === 'other'

  if (!open) {
    return (
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
        Edit details
      </Button>
    )
  }
  return (
    <div className="w-full space-y-2">
      <label className="block text-ui-sm font-semibold text-ink">Type
<select value={form.type_id} onChange={(e) => setForm({ ...form, type_id: e.target.value })} className={input}>
        {types.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </select>
</label>
      {isOther && (
        <label className="block text-ui-sm font-semibold text-ink">What kind?
<input value={form.other_type_text} onChange={(e) => setForm({ ...form, other_type_text: e.target.value })} className={input} />
</label>
      )}
      <label className="block text-ui-sm font-semibold text-ink">Name
<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={input} />
</label>
      <label className="block text-ui-sm font-semibold text-ink">Phone
<input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} type="tel" className={input} />
</label>
      <label className="block text-ui-sm font-semibold text-ink">Company
<input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} className={input} />
</label>
      <label className="block text-ui-sm font-semibold text-ink">Email
<input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} type="email" className={input} />
</label>
      <label className="block text-ui-sm font-semibold text-ink">Notes
<textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={2} className={input} />
</label>
      {error && <p className="text-sm font-medium text-red-800">{error}</p>}
      <div className="flex gap-3">
        <Button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            setError(null)
            try {
              const res = await fetch(`/api/referral-partners/${p.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(form),
              })
              const json = await res.json().catch(() => ({}))
              if (res.status === 409 && json.partner) {
                throw new Error(`That phone is already ${json.partner.name} (${assignedToLabel(json.partner)})`)
              }
              if (!res.ok) throw new Error(json.error || 'Could not save')
              setOpen(false)
              onSaved()
            } catch (e) {
              setError(e instanceof Error ? e.message : 'Could not save')
            } finally {
              setBusy(false)
            }
          }}
        >
          Save
        </Button>
        <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

function ManageSection({
  detail,
  reps,
  onDone,
}: {
  detail: Detail
  reps: Array<{ id: string; full_name: string | null }>
  onDone: () => void
}) {
  const [open, setOpen] = useState(false)
  const [userId, setUserId] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function run(body: Record<string, unknown>) {
    setBusy(true)
    setError(null)
    try {
      await postAssignment(detail.partner.id, { ...body, reason })
      setReason('')
      onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save')
    } finally {
      setBusy(false)
    }
  }

  const input = 'mt-1 min-h-tap w-full rounded-lg border border-gray-300 px-3 py-2 text-base text-[#2c2c2a]'
  if (!open) {
    return (
      <Button type="button" variant="secondary" onClick={() => setOpen(true)} className="self-start">
        Reassign or open up
      </Button>
    )
  }
  return (
    <Card className="space-y-2 p-4">
      <h2 className="text-ui-lg font-semibold">Reassign or open up</h2>
      <p className="text-ui-base">Pick a person and give a reason. Opening up or making it a Company Relationship needs only the reason.</p>
      <select value={userId} onChange={(e) => setUserId(e.target.value)} className={input}>
        <option value="">Assigned to…</option>
        {reps.map((r) => (
          <option key={r.id} value={r.id}>
            {r.full_name ?? r.id}
          </option>
        ))}
      </select>
      <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (required)" className={input} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy || !userId || !reason.trim()} onClick={() => run({ action: 'reassign', user_id: userId })}>
          Reassign
        </Button>
        {detail.partner.status !== 'company_relationship' && (
          <Button type="button" variant="secondary" disabled={busy || !reason.trim()} onClick={() => run({ action: 'company_relationship' })}>
            Mark Company Relationship
          </Button>
        )}
        {detail.partner.status !== 'open' && (
          <Button type="button" variant="secondary" disabled={busy || !reason.trim()} onClick={() => run({ action: 'open' })}>
            Make open
          </Button>
        )}
      </div>
      {error && <p className="text-sm font-medium text-red-800">{error}</p>}
    </Card>
  )
}
