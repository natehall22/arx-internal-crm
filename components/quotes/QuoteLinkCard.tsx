'use client'

import { ChevronDown } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { useOrgFeatures, useRoofingWord } from '@/hooks/useOrgFeatures'
import AgreementFormLine from '@/components/signing/AgreementFormLine'
import type { AgreementFormView } from '@/lib/signing/agreement-form'
import { creditLaneWords } from '@/lib/sale-credit-words'
import { Button, Card, CardContent, CardHeader, CardTitle, toast } from '@/components/ui'

type Status = {
  opportunityId: string | null
  customerEmail: string | null
  status: string
  optionalCount: number
  totalCents: number
  recurringCount?: number
  pdfHref?: string | null
  deposit: { mode: string; percent: number; fixedCents: number; overridden: boolean; cents: number }
  company: { depositMode: string; depositPercent: number; depositFixedCents: number }
  problems: string[]
  link: { active: boolean; expiresAt: string; revoked: boolean; firstOpenedAt: string | null; lastOpenedAt: string | null; sentTo: string | null; sentAt: string | null } | null
  approval: { typedName: string; approvedAt: string; ip: string | null; totalCents: number; recurringEstimateCents?: number; /** The estimate includes a membership package: it is a term total, not a first season. */ recurringIsTerm?: boolean; planOnly?: boolean; depositCents: number; finalized: boolean; error: string | null; jobId: string | null; chosen: string[]; declined: string[] } | null
  /** The company's separate agreement (only on the first read, for an approved quote). */
  agreement?: AgreementFormView | null
}

const money = (c: number) => (c / 100).toLocaleString(undefined, { style: 'currency', currency: 'USD' })
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

/** The one tap that says the customer has the quote, on paper, on a screen or by text. The status it sets is still "Sent". */
export const MARK_SENT_LABEL = 'Mark as presented or sent'

/**
 * Staff side of quote approval, on the proposal page (switch `quoteApproval`): send the customer's link, copy it, stop it,
 * set this quote's own deposit, and see the approval. Route /api/proposals/[id]/quote-link; rules lib/quotes/*.
 */
export default function QuoteLinkCard({ proposalId, onSent, onMarkSent, marking = false }: { proposalId: string; /** The quote was emailed: the page reloads its status. */ onSent?: () => void; /** The page's own "Mark as presented or sent". */ onMarkSent?: () => void; marking?: boolean }) {
  const [s, setS] = useState<Status | null>(null)
  const [busy, setBusy] = useState(false)
  const [email, setEmail] = useState('')
  const [mode, setMode] = useState('default')
  const [value, setValue] = useState('')
  const [url, setUrl] = useState('')
  const laneWords = creditLaneWords(useOrgFeatures().canvassing)
  const rw = useRoofingWord()
  const [credit, setCredit] = useState<{ closerUserId: string; setterUserId: string; isSelfGenerated: boolean } | null>(null)
  const [canChange, setCanChange] = useState(true)
  /** Decided once, when the sale credit arrives: picking a closer must not fold the setter away. */
  const [termsOpen, setTermsOpen] = useState<boolean | null>(null)
  const [users, setUsers] = useState<Array<{ id: string; full_name: string | null }>>([])

  const base = `/api/proposals/${proposalId}/quote-link`
  const apply = useCallback((d: Status) => {
    setS((was) => ({ agreement: was?.agreement, ...d }))
    setEmail((e) => e || d.customerEmail || '')
    setMode(d.deposit.overridden ? d.deposit.mode : 'default')
    setValue(d.deposit.overridden ? String(d.deposit.mode === 'percent' ? d.deposit.percent : (d.deposit.fixedCents / 100).toFixed(2)) : '')
  }, [])

  const oppId = s?.opportunityId ?? null
  useEffect(() => {
    if (!oppId) return
    void Promise.all([
      fetch(`/api/opportunities/${oppId}/sale-credit`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)),
      fetch('/api/users').then((r) => (r.ok ? r.json() : { users: [] })),
    ])
      .then(([c, u]) => {
        if (c) {
          setCredit({ closerUserId: c.closerUserId || '', setterUserId: c.setterUserId || '', isSelfGenerated: c.isSelfGenerated === true })
          setCanChange(c.canChange !== false)
        }
        setUsers(u?.users ?? [])
      })
      .catch(() => null)
  }, [oppId])

  useEffect(() => {
    void fetch(base, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((d) => d && apply(d)).catch(() => null)
  }, [base, apply])

  async function act(body: Record<string, unknown>, ok?: string) {
    if ((body.action === 'send' || body.action === 'link')) {
      if (!credit?.closerUserId) return toast.error(laneWords.pickCloserShort)
      body = { ...body, saleCredit: { closerUserId: credit.closerUserId, setterUserId: credit.isSelfGenerated ? null : credit.setterUserId || null, isSelfGenerated: credit.isSelfGenerated } }
    }
    setBusy(true)
    const res = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
    const d = res ? ((await res.json().catch(() => ({}))) as Status & { url?: string; emailed?: { ok: boolean } | null; error?: string }) : null
    setBusy(false)
    if (!res?.ok || !d) return toast.error(d?.error || 'Something went wrong')
    if (d.url) setUrl(d.url)
    apply(d)
    if (body.action === 'send' && !d.emailed?.ok) return toast.error('Link made, but the email did not send. Copy the link and text it instead.')
    if (ok) toast.success(ok)
    if (body.action === 'send') onSent?.()
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      toast.success('Link copied')
    } catch {
      toast.error('Could not copy. Select the link and copy it.')
    }
  }

  function saveDeposit() {
    if (mode === 'default') return void act({ action: 'deposit', mode: null }, 'Deposit saved')
    void act({ action: 'deposit', mode, value: mode === 'none' ? 0 : Number(value.replace(/[$,\s]/g, '')) }, 'Deposit saved')
  }

  if (credit && termsOpen === null) setTermsOpen(!credit.closerUserId)

  if (!s) return null
  const a = s.approval

  return (
    <Card id="quote-link" className="mt-8">
      <CardHeader>
        <CardTitle>Customer approval link</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-ui-base text-ink">
        {a ? (
          <div className="flex flex-col gap-1">
            <p className="font-semibold">Approved by {a.typedName}</p>
            <p>{when(a.approvedAt)}{a.ip ? ` · ${a.ip}` : ''}</p>
            <p>{a.totalCents > 0 ? `Total ${money(a.totalCents)}` : 'Recurring service only (no job or deposit)'}{a.recurringEstimateCents ? ` · recurring service, about ${money(a.recurringEstimateCents)} ${a.recurringIsTerm ? 'membership term total' : 'est. first season'} (a separate recurring sale, not part of the job)` : ''}{a.depositCents > 0 ? ` · deposit ${money(a.depositCents)}` : ''}</p>
            {s.pdfHref ? <p><a href={s.pdfHref} className="inline-flex min-h-tap items-center font-semibold underline">Approved copy (PDF)</a></p> : null}
            {a.chosen.length ? <p>Chose: {a.chosen.join(', ')}</p> : null}
            {a.declined.length ? <p>Left out: {a.declined.join(', ')}</p> : null}
            {!a.finalized ? (
              <div className="flex flex-col gap-2">
                <p className="font-semibold">{a.error ? `Setup stopped: ${a.error}` : a.planOnly ? 'Setting up the service plan…' : 'Setting up the job…'}</p>
                <Button className="min-h-tap self-start" loading={busy} onClick={() => void act({ action: 'finish' }, 'Finished')}>Finish setup</Button>
              </div>
            ) : null}
            {s.agreement ? <div className="mt-2"><AgreementFormLine view={s.agreement} /></div> : null}
          </div>
        ) : (
          <>
            {s.problems.length ? (
              <ul className="list-disc pl-5">{s.problems.map((p) => <li key={p}>{p}</li>)}</ul>
            ) : null}
            <p>
              {s.recurringCount && s.totalCents <= 0 ? 'Recurring service only' : `Total ${money(s.totalCents)}`}{s.optionalCount ? ` with the default choices (${s.optionalCount} optional ${s.optionalCount === 1 ? 'item' : 'items'})` : ''}
              {s.deposit.cents > 0 ? ` · deposit ${money(s.deposit.cents)}` : ' · no deposit'}
            </p>
            {/* Folded: both are usually right already. It opens by itself when no one is picked for the sale. */}
            <details className="group rounded-ui border border-surface-line px-3" data-testid="quote-terms" open={termsOpen === true} onToggle={(e) => setTermsOpen(e.currentTarget.open)}>
              <summary className="flex min-h-tap cursor-pointer list-none items-center justify-between gap-2 py-1 font-semibold [&::-webkit-details-marker]:hidden">
                <span className="text-sm">Deposit and credit{credit?.closerUserId ? ` · ${users.find((u) => u.id === credit.closerUserId)?.full_name ?? ''}` : ''}</span>
                <ChevronDown aria-hidden="true" className="h-[18px] w-[18px] shrink-0 group-open:rotate-180" />
              </summary>
              <div className="flex flex-col gap-4 pb-3">
            <fieldset className="flex flex-col gap-2">
              <legend className="font-semibold">Deposit for this quote</legend>
              <select value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Deposit for this quote" className="min-h-tap rounded-ui border border-surface-line px-3 text-base text-ink">
                <option value="default">Company default</option>
                <option value="none">No deposit</option>
                <option value="percent">Percent of total</option>
                <option value="fixed">Fixed amount</option>
              </select>
              {mode === 'percent' || mode === 'fixed' ? (
                <input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} aria-label="Deposit value" placeholder={mode === 'percent' ? '25' : '500.00'} className="min-h-tap w-40 rounded-ui border border-surface-line px-3 text-base text-ink" />
              ) : null}
              <Button className="min-h-tap self-start" variant="secondary" loading={busy} onClick={saveDeposit}>Save deposit</Button>
            </fieldset>
            {credit ? (
              <fieldset className="flex flex-col gap-2">
                <legend className="font-semibold">Sale credit (what commission is paid on)</legend>
                <select value={credit.closerUserId} disabled={!canChange} onChange={(e) => setCredit({ ...credit, closerUserId: e.target.value })} aria-label={laneWords.closer} className="min-h-tap rounded-ui border border-surface-line px-3 text-base text-ink disabled:bg-gray-200">
                  <option value="">{laneWords.pickCloser}</option>
                  {users.map((u) => <option key={u.id} value={u.id}>{u.full_name || 'Unnamed'}</option>)}
                </select>
                {laneWords.showSetter && (
                  <>
                <select value={credit.isSelfGenerated ? '' : credit.setterUserId} disabled={!canChange || credit.isSelfGenerated} onChange={(e) => setCredit({ ...credit, setterUserId: e.target.value })} aria-label={rw('Setter', 'Field rep')} className="min-h-tap rounded-ui border border-surface-line px-3 text-base text-ink disabled:bg-gray-200">
                  <option value="">{rw('No setter', 'No field rep')}</option>
                  {users.map((u) => <option key={u.id} value={u.id}>{u.full_name || 'Unnamed'}</option>)}
                </select>
                <label className="flex min-h-tap items-center gap-3">
                  <input type="checkbox" className="h-5 w-5" checked={credit.isSelfGenerated} disabled={!canChange} onChange={(e) => setCredit({ ...credit, isSelfGenerated: e.target.checked })} />
                  <span>{rw('The closer found this customer themselves', 'The salesperson found this customer themselves')}</span>
                </label>
                  </>
                )}
              </fieldset>
            ) : null}
              </div>
            </details>
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Send to</span>
              <input type="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} className="min-h-tap rounded-ui border border-surface-line px-3 text-base text-ink" />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <Button className="min-h-tap whitespace-nowrap px-2 text-sm" loading={busy} disabled={s.problems.length > 0 || !email.trim()} onClick={() => void act({ action: 'send', email: email.trim() }, 'Quote sent')}>Email quote link</Button>
              <Button className="min-h-tap whitespace-nowrap px-2 text-sm" variant="secondary" loading={busy} disabled={s.problems.length > 0} onClick={() => void act({ action: 'link' }, 'Link ready. Not sent yet.')}>Get link to text</Button>
            </div>
            {url ? (
              <div className="flex flex-col gap-2">
                <input readOnly value={url} aria-label="Quote link" onFocus={(e) => e.currentTarget.select()} className="min-h-tap rounded-ui border border-surface-line px-3 text-base text-ink" />
                <Button className="min-h-tap self-start" variant="secondary" onClick={() => void copy()}>Copy link</Button>
              </div>
            ) : null}
            {s.status === 'draft' && s.link?.active && onMarkSent ? (
              <div className="flex flex-col gap-2 rounded-ui border border-surface-line p-3" data-testid="link-not-sent">
                <p>Copying the link sends nothing. After you text it, tap {MARK_SENT_LABEL}.</p>
                <Button className="min-h-tap self-start" loading={marking} onClick={onMarkSent}>{MARK_SENT_LABEL}</Button>
              </div>
            ) : null}
            {s.link ? (
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
              <p>
                {s.link.revoked ? 'Link stopped' : s.link.active ? `Works until ${day(s.link.expiresAt)}` : 'Link expired'}
                <span className="block">{s.link.firstOpenedAt ? `Opened ${day(s.link.lastOpenedAt ?? s.link.firstOpenedAt)}` : 'Not opened yet'}</span>
                {/* Only when it went somewhere other than what the Send to box holds. */}
                {s.link.sentTo && s.link.sentTo !== email.trim() ? <span className="block break-all">Sent to {s.link.sentTo}</span> : null}
              </p>
              {s.link.active ? <Button className="min-h-tap" variant="ghost" loading={busy} onClick={() => void act({ action: 'revoke' }, 'Link stopped')}>Stop link</Button> : null}
              </div>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  )
}
