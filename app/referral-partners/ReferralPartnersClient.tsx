'use client'

import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useMemo, useState } from 'react'

import { usePartnerSearch } from '@/components/referral-partners/usePartnerSearch'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { StatTiles } from '@/components/ui/stat-tiles'
import { partnerScopeFromParam, partnerTiles, type PartnerScope, type PartnerSummary } from '@/lib/referral-partner-tiles'
import {
  assignedToLabel,
  formatOpensIn,
  partnerTypeLabel,
  type PartnerListItem,
  type ReferralPartnerStatus,
} from '@/lib/referral-partners'
import { formatPhone } from '@/lib/format'

type Scope = PartnerScope

export function OwnerBadge({ partner }: { partner: Pick<PartnerListItem, 'status' | 'assignee' | 'is_mine'> }) {
  const tone: Record<ReferralPartnerStatus, string> = {
    assigned: partner.is_mine ? 'bg-green-100 text-green-900' : 'bg-gray-100 text-[#2c2c2a]',
    open: 'bg-amber-100 text-amber-900',
    company_relationship: 'bg-blue-100 text-blue-900',
  }
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${tone[partner.status]}`}>
      {partner.is_mine ? 'Assigned To you' : `Assigned To: ${assignedToLabel(partner)}`.replace('Assigned To: Open', 'Open')}
    </span>
  )
}

export default function ReferralPartnersClient({
  types,
  canManage,
}: {
  types: Array<{ id: string; name: string }>
  canManage: boolean
}) {
  const params = useSearchParams()
  const [query, setQuery] = useState('')
  const scopeParam = params.get('scope')
  const [scope, setScope] = useState<Scope>(partnerScopeFromParam(scopeParam))
  // A tile (or a link) opened the list on a scope: follow it when the address changes.
  useEffect(() => { if (scopeParam) setScope(partnerScopeFromParam(scopeParam)) }, [scopeParam])
  const [summary, setSummary] = useState<PartnerSummary | null>(null)
  useEffect(() => {
    let live = true
    fetch('/api/referral-partners/summary', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (live) setSummary(j) })
      .catch(() => null)
    return () => { live = false }
  }, [])
  const tiles = useMemo(() => partnerTiles(summary, canManage), [summary, canManage])
  const [adding, setAdding] = useState(params.get('add') === '1')
  const addParam = params.get('add')
  useEffect(() => {
    if (addParam === '1') setAdding(true)
  }, [addParam])
  const { partners, loading, error } = usePartnerSearch(query, scope)

  // The tiles ARE the filters: tap one to see those partners, tap it again for everyone. They stay real links.
  const filterTiles = tiles.map((tile) => {
    const to = tile.key === 'jobs' ? null : (tile.key as Scope)
    if (!to) return canManage ? tile : { ...tile, onClick: () => setScope('mine') }
    return { ...tile, selected: scope === to, onClick: () => setScope(scope === to ? 'all' : to) }
  })

  return (
    <PageShell nav={false} width="list">
      <PageHeader
        title="Referral Partners"
        className="pb-0"
        actions={canManage ? <Link href="/referral-partners/manage" className={buttonVariants({ variant: 'secondary' })}>Manage</Link> : undefined}
        primary={<Button type="button" onClick={() => setAdding((v) => !v)}>{adding ? 'Close' : 'Add partner'}</Button>}
      />

      <section aria-label="Referral partners at a glance"><StatTiles tiles={filterTiles} /></section>

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search partners"
          placeholder="Search name, company or phone"
          className="min-h-tap w-full rounded-ui border border-[var(--ui-field-line,#8a877d)] bg-white px-3 text-base text-[#2c2c2a] sm:max-w-sm"
        />
        {scope !== 'all' ? <Button type="button" variant="secondary" onClick={() => setScope('all')}>Show all partners</Button> : null}
      </div>

      {adding && (
        <div className="max-w-xl">
          <AddPartnerForm
            types={types}
            initialName={query.match(/\d/) ? '' : query}
            initialPhone={query.match(/^[\d\s()+.-]+$/) ? query : ''}
          />
        </div>
      )}

      <div className="grid items-start gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {error && <p className="col-span-full rounded-lg bg-red-50 p-3 text-sm font-medium text-red-900">{error}</p>}
        {loading && partners.length === 0 && <div className="col-span-full h-20 animate-pulse rounded-card bg-gray-200" />}
        {!loading && !error && partners.length === 0 && (
          <Card className="col-span-full p-6 text-center">
            {query || scope !== 'all' ? (
              <p className="text-ui-base">
                No match.{' '}
                {query && (
                  <button type="button" onClick={() => setAdding(true)} className="min-h-tap font-semibold underline">
                    Add &ldquo;{query}&rdquo;
                  </button>
                )}
              </p>
            ) : (
              <p className="text-ui-base">
                Add the agents and partners you network with. They&apos;re yours, and you get paid on jobs they send.
              </p>
            )}
          </Card>
        )}
        {partners.map((p) => (
          <PartnerRow key={p.id} partner={p} />
        ))}
      </div>
    </PageShell>
  )
}

function PartnerRow({ partner }: { partner: PartnerListItem }) {
  const opens = formatOpensIn(partner.days_until_open)
  return (
    <Link href={`/referral-partners/${partner.id}`} className="look-card block h-full rounded-card border border-surface-line bg-surface p-3 shadow-card hover:border-accent">
      <p className="break-words text-ui-base font-semibold text-ink">{partner.name}</p>
      <p className="break-words text-ui-sm text-ink">
        {[partner.company, partnerTypeLabel(partner), partner.phone ? formatPhone(partner.phone) : null].filter(Boolean).join(' · ')}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <OwnerBadge partner={partner} />
        {partner.similar ? <span className="text-ui-sm font-medium">Similar spelling</span> : null}
        {partner.is_mine && opens ? <span className="text-ui-sm font-medium">{opens}</span> : null}
      </div>
    </Link>
  )
}

function AddPartnerForm({
  types,
  initialName,
  initialPhone,
}: {
  types: Array<{ id: string; name: string }>
  initialName: string
  initialPhone: string
}) {
  const router = useRouter()
  const [typeId, setTypeId] = useState('')
  const [otherText, setOtherText] = useState('')
  const [name, setName] = useState(initialName)
  const [phone, setPhone] = useState(initialPhone)
  const [company, setCompany] = useState('')
  const [email, setEmail] = useState('')
  const [notes, setNotes] = useState('')
  const [more, setMore] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [existing, setExisting] = useState<PartnerListItem | null>(null)

  const isOther = types.find((t) => t.id === typeId)?.name.toLowerCase() === 'other'

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    setExisting(null)
    try {
      const res = await fetch('/api/referral-partners', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type_id: typeId,
          other_type_text: otherText,
          name,
          phone,
          company,
          email,
          notes,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (res.status === 409 && json.partner) {
        setExisting(json.partner)
        return
      }
      if (!res.ok) throw new Error(json.error || 'Could not save')
      router.push(`/referral-partners/${json.partner.id}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save')
    } finally {
      setSaving(false)
    }
  }

  const input = 'w-full rounded-lg border border-gray-300 px-3 py-3 text-base text-[#2c2c2a]'

  return (
    <form onSubmit={submit} className="mt-3 space-y-3 rounded-lg border border-gray-200 bg-white p-3">
      <select value={typeId} onChange={(e) => setTypeId(e.target.value)} required className={input}>
        <option value="">Type…</option>
        {types.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </select>
      {isOther && (
        <input value={otherText} onChange={(e) => setOtherText(e.target.value)} placeholder="What kind?" className={input} />
      )}
      <input value={name} onChange={(e) => setName(e.target.value)} required placeholder="Name" className={input} />
      <input
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        required
        type="tel"
        inputMode="tel"
        placeholder="Phone"
        className={input}
      />
      <input value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Company (optional)" className={input} />
      {more ? (
        <>
          <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" placeholder="Email (optional)" className={input} />
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes (optional)" rows={2} className={input} />
        </>
      ) : (
        <button type="button" onClick={() => setMore(true)} className="text-sm font-semibold text-brand-800">
          + Email, notes
        </button>
      )}

      {existing && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-[#2c2c2a]">
          That phone number is already in the system:{' '}
          <Link href={`/referral-partners/${existing.id}`} className="font-semibold text-brand-800 underline">
            {existing.name}
          </Link>{' '}
          — {existing.status === 'assigned' ? `Assigned To ${assignedToLabel(existing)}` : assignedToLabel(existing)}.
        </div>
      )}
      {error && <p className="text-sm font-medium text-red-800">{error}</p>}

      <Button type="submit" size="lg" disabled={saving} className="w-full">
        {saving ? 'Saving…' : 'Save — Assigned To me'}
      </Button>
    </form>
  )
}
