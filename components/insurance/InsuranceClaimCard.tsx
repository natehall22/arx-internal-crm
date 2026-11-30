'use client'

import DepreciationPackage from '@/components/insurance/DepreciationPackage'
import { useCallback, useEffect, useState } from 'react'

import type { ClaimView } from '@/lib/insurance-claims/db'
import { CLAIM_INVOICE_INFO, CLAIM_INVOICE_KINDS, MORTGAGE_CHECK_LABELS, MORTGAGE_CHECK_STATUSES, suggestedInvoiceKinds, type ClaimInvoiceKind } from '@/lib/insurance-claims/rules'

const field = 'min-h-[44px] rounded-lg border border-gray-300 px-3 text-base text-gray-900 bg-white'
const btn = 'min-h-[44px] rounded-lg border border-gray-300 bg-white px-4 text-sm font-medium text-gray-900 hover:bg-gray-50 disabled:opacity-50'
const btnPrimary = 'min-h-[44px] rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50'

const usd = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const dollars = (cents: number | null | undefined) => (cents == null ? '' : (cents / 100).toFixed(2))
const toCents = (v: string): number | null => {
  const n = Number(v.replace(/[$,\s]/g, ''))
  return v.trim() !== '' && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null
}
const dayFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const longDayFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
const dayText = (ymd: string) => dayFmt.format(new Date(`${ymd}T12:00:00Z`))

type MoneyView = NonNullable<ClaimView['money']>

/**
 * The claim card on the job page (insurance switch on, insurance jobs): the stage, its next step and due day, the money that
 * follows the stages (carrier vs homeowner, one tap to make the stage invoice), the mortgage-company check, the adjuster
 * meeting and the depreciation package. Reads/writes /api/ops/jobs/[id]/claim*.
 */
export default function InsuranceClaimCard({ jobId, stage, canEdit }: { jobId: string; stage: string | null; canEdit: boolean }) {
  const [claim, setClaim] = useState<ClaimView | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [step, setStep] = useState('')
  const [due, setDue] = useState('')
  const [amounts, setAmounts] = useState<Partial<Record<ClaimInvoiceKind, string>>>({})
  const [ded, setDed] = useState('')
  const [supReq, setSupReq] = useState('')
  const [mortCo, setMortCo] = useState('')
  const [mDate, setMDate] = useState('')
  const [mTime, setMTime] = useState('10:00')

  const apply = useCallback((c: ClaimView) => {
    setClaim(c)
    setStep(c.manualStep?.step ?? '')
    setDue(c.manualStep?.dueOn ?? '')
    setDed(dollars(c.money?.deductibleCents))
    setSupReq(dollars(c.money?.supplementRequestedCents))
    setMortCo(c.mortgage?.company ?? '')
    setMDate(c.meeting?.localDate ?? '')
    setMTime(c.meeting?.localTime ?? '10:00')
  }, [])

  const load = useCallback(async () => {
    const res = await fetch(`/api/ops/jobs/${jobId}/claim`, { cache: 'no-store' }).catch(() => null)
    if (!res?.ok) return setFailed(true)
    const d = (await res.json().catch(() => null)) as { claim?: ClaimView } | null
    if (d?.claim) {
      setFailed(false)
      apply(d.claim)
    } else setFailed(true)
  }, [jobId, apply])

  // Reload when the stage changes (the job page saved it): the next step follows the stage.
  useEffect(() => {
    void load()
  }, [load, stage])

  async function call(key: string, url: string, method: string, body: unknown, okText: string) {
    setBusy(key)
    setMsg(null)
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
    const d = res ? ((await res.json().catch(() => ({}))) as { error?: string; claim?: ClaimView; syncError?: string | null; number?: string }) : null
    setBusy(null)
    if (!res?.ok) {
      setMsg({ ok: false, text: d?.error || 'Could not save' })
      if (res?.status === 409) void load()
      return false
    }
    setMsg({ ok: true, text: d?.syncError ? `${okText} The calendar did not take it: ${d.syncError}` : okText })
    if (d?.claim) apply(d.claim)
    else await load()
    return true
  }

  const patch = (key: string, p: Record<string, unknown>, okText = 'Saved.') => call(key, `/api/ops/jobs/${jobId}/claim`, 'PATCH', { ...p, version: claim?.version ?? undefined }, okText)

  if (failed) return null
  // roofing-ok: insurance-gated
  if (!claim) return <div className="bg-white rounded-xl shadow-sm border p-4 sm:p-6 text-sm text-gray-700">Loading claim…</div>
  if (!claim.ready) {
    return (
      <div className="bg-white rounded-xl shadow-sm border p-4 sm:p-6">
        <h2 className="text-base sm:text-lg font-semibold text-gray-900">Claim tracking</h2> {/* roofing-ok: insurance-gated */}
        <p className="mt-2 text-sm text-gray-700">Claim tracking is not set up yet for this company. The stage and amounts above keep working.</p> {/* roofing-ok: insurance-gated */}
      </div>
    )
  }

  const money: MoneyView | null = claim.money
  const suggested = suggestedInvoiceKinds(claim.stage)
  const next = claim.next
  const nextTone = next?.state === 'overdue' ? 'bg-red-50 border-red-300 text-red-900' : next?.state === 'due_today' ? 'bg-amber-50 border-amber-300 text-amber-900' : 'bg-gray-50 border-gray-200 text-gray-900'

  return (
    <div className="bg-white rounded-xl shadow-sm border p-4 sm:p-6 flex flex-col gap-5" id="claim-card">
      <div>
        <h2 className="text-base sm:text-lg font-semibold text-gray-900">Claim{claim.claimNumber ? ` ${claim.claimNumber}` : ''}</h2> {/* roofing-ok: insurance-gated */}
        <p className="text-sm text-gray-700">{[claim.insuranceCompany, claim.stageLabel].filter(Boolean).join(' · ') || 'No stage yet'}{claim.stageEnteredOn ? ` · since ${dayText(claim.stageEnteredOn)}` : ''}</p>
      </div>
      {msg ? <p role="status" className={`text-sm ${msg.ok ? 'text-green-800' : 'text-red-800'}`}>{msg.text}</p> : null}

      {/* Next step */}
      {claim.settings.nextSteps ? (
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-gray-900">Next step</h3>
          {next ? (
            <div className={`rounded-lg border p-3 text-sm ${nextTone}`}>
              <p className="font-medium">{next.step}</p>
              <p>
                {next.dueOn ? (next.state === 'overdue' ? `${next.overdueDays} day${next.overdueDays === 1 ? '' : 's'} late (was due ${dayText(next.dueOn)})` : next.state === 'due_today' ? 'Due today' : `Due ${dayText(next.dueOn)}`) : 'No due day'}
                {next.source === 'default' ? ' · standard step for this stage' : ''}
              </p>
            </div>
          ) : (
            <p className="text-sm text-gray-700">No next step for this stage.</p>
          )}
          {canEdit ? (
            <div className="flex flex-col gap-2 sm:flex-row">
              <input aria-label="Next step" className={`${field} flex-1`} maxLength={200} placeholder="Write your own next step" value={step} onChange={(e) => setStep(e.target.value)} />
              <input aria-label="Due day" type="date" className={field} value={due} onChange={(e) => setDue(e.target.value)} />
              <button className={btn} disabled={busy === 'step'} onClick={() => void patch('step', { nextStep: step.trim() || null, nextDueOn: due || null })}>Save step</button>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Money follows the stages */}
      {money ? (
        <section className="flex flex-col gap-3">
          <h3 className="text-sm font-semibold text-gray-900">Money</h3>
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-lg border border-gray-200 p-3">
              <p className="text-sm text-gray-700">Owed by the carrier</p>
              <p className="text-lg font-semibold text-gray-900">{usd(money.carrierOwedCents)}</p>
            </div>
            <div className="rounded-lg border border-gray-200 p-3">
              <p className="text-sm text-gray-700">Owed by the homeowner</p> {/* roofing-ok: insurance-gated */}
              <p className="text-lg font-semibold text-gray-900">{usd(money.homeownerOwedCents)}</p>
            </div>
          </div>
          <ul className="flex flex-col gap-2">
            {CLAIM_INVOICE_KINDS.map((kind) => {
              const row = money.rows.find((r) => r.kind === kind)
              if (!row) return null
              const info = CLAIM_INVOICE_INFO[kind]
              return (
                <li key={kind} className={`rounded-lg border p-3 ${suggested.includes(kind) && !row.invoice ? 'border-indigo-300 bg-indigo-50' : 'border-gray-200'}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-medium text-gray-900">{info.label}</p>
                      <p className="text-sm text-gray-700">{info.payer === 'carrier' ? 'Paid by the carrier' : 'Paid by the homeowner'}{row.expectedCents != null ? ` · expect ${usd(row.expectedCents)}` : ''}</p> {/* roofing-ok: insurance-gated */}
                    </div>
                    {row.invoice ? <p className="text-sm text-gray-900">{row.invoice.paidCents >= row.invoice.totalCents ? 'Paid' : `${usd(row.owedCents)} owed`}</p> : null}
                  </div>
                  {row.invoice ? (
                    <p className="mt-1 text-sm text-gray-700">Invoice {(money.invoices.find((i) => i.kind === kind) as { number: string } | undefined)?.number} · {row.invoice.status}</p>
                  ) : canEdit ? (
                    <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                      {row.expectedCents == null ? <input aria-label={`${info.label} amount`} inputMode="decimal" className={`${field} sm:w-40`} placeholder="Amount ($)" value={amounts[kind] ?? ''} onChange={(e) => setAmounts({ ...amounts, [kind]: e.target.value })} /> : null}
                      <button
                        className={btnPrimary}
                        disabled={busy === `inv-${kind}`}
                        onClick={() => void call(`inv-${kind}`, `/api/ops/jobs/${jobId}/claim/invoice`, 'POST', { kind, ...(row.expectedCents == null ? { amount: amounts[kind] } : {}) }, `${info.label} invoice made as a draft. Send it from Invoices.`)}
                      >
                        Make {info.label} invoice
                      </button>
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
          {canEdit ? (
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-sm text-gray-900">Deductible ($)
                <input inputMode="decimal" className={field} value={ded} onChange={(e) => setDed(e.target.value)} onBlur={() => { const c = ded.trim() === '' ? null : toCents(ded); if (c !== (money.deductibleCents ?? null)) void patch('ded', { deductibleCents: c }) }} />
              </label>
              <label className="flex flex-col gap-1 text-sm text-gray-900">Supplement requested ($)
                <input inputMode="decimal" className={field} value={supReq} onChange={(e) => setSupReq(e.target.value)} onBlur={() => { const c = supReq.trim() === '' ? null : toCents(supReq); if (c !== (money.supplementRequestedCents ?? null)) void patch('sup', { supplementRequestedCents: c }) }} />
              </label>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Mortgage company check */}
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold text-gray-900">Mortgage company check</h3>
        <p className="text-sm text-gray-700">When the ACV check is made out to the homeowner and their mortgage company, track it here until it is deposited.</p> {/* roofing-ok: insurance-gated */}
        {canEdit ? (
          <div className="flex flex-col gap-2 sm:flex-row">
            <input aria-label="Mortgage company" className={`${field} flex-1`} maxLength={120} placeholder="Mortgage company" value={mortCo} onChange={(e) => setMortCo(e.target.value)} onBlur={() => { if ((mortCo.trim() || null) !== (claim.mortgage?.company ?? null)) void patch('mort', { mortgageCompany: mortCo.trim() || null }) }} />
            <select aria-label="Check status" className={field} value={claim.mortgage?.status ?? ''} onChange={(e) => void patch('mortst', { mortgageCheckStatus: e.target.value || null })}>
              <option value="">No check to track</option>
              {MORTGAGE_CHECK_STATUSES.map((s) => <option key={s} value={s}>{MORTGAGE_CHECK_LABELS[s]}</option>)}
            </select>
          </div>
        ) : (
          <p className="text-sm text-gray-900">{claim.mortgage ? `${claim.mortgage.company ?? 'Mortgage company'} · ${claim.mortgage.status ? MORTGAGE_CHECK_LABELS[claim.mortgage.status as keyof typeof MORTGAGE_CHECK_LABELS] ?? claim.mortgage.status : 'no check'}` : 'None.'}</p>
        )}
      </section>

      {/* Adjuster meeting */}
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold text-gray-900">Adjuster meeting</h3> {/* roofing-ok: insurance-gated */}
        {claim.meeting ? (
          <p className="text-sm text-gray-900">
            {longDayFmt.format(new Date(`${claim.meeting.localDate}T12:00:00Z`))} at {claim.meeting.localTime} ({claim.timeZone}){claim.meeting.userName ? ` · ${claim.meeting.userName}` : ''}
          </p>
        ) : (
          <p className="text-sm text-gray-700">Not booked.</p>
        )}
        {claim.meeting?.syncError ? <p className="text-sm text-amber-900">Calendar: {claim.meeting.syncError}</p> : null}
        {canEdit ? (
          <div className="flex flex-col gap-2 sm:flex-row">
            <input aria-label="Meeting day" type="date" className={field} value={mDate} onChange={(e) => setMDate(e.target.value)} />
            <input aria-label="Meeting time" type="time" className={field} value={mTime} onChange={(e) => setMTime(e.target.value)} />
            <button className={btn} disabled={busy === 'meet' || !mDate || !mTime} onClick={() => void call('meet', `/api/ops/jobs/${jobId}/claim/meeting`, 'POST', { date: mDate, time: mTime, version: claim.version ?? undefined }, 'Meeting saved and sent to the closer’s calendar.')}>{claim.meeting ? 'Move meeting' : 'Book meeting'}</button> {/* roofing-ok: insurance-gated */}
            {claim.meeting ? <button className={btn} disabled={busy === 'unmeet'} onClick={() => void call('unmeet', `/api/ops/jobs/${jobId}/claim/meeting`, 'DELETE', { version: claim.version ?? undefined }, 'Meeting removed.')}>Remove</button> : null}
          </div>
        ) : null}
      </section>

      <DepreciationPackage
        jobId={jobId}
        canEdit={canEdit}
        adjusterEmail={claim.adjusterEmail}
        sentAt={claim.package.sentAt}
        sentTo={claim.package.sentTo}
        followUpDue={claim.package.followUpDue}
        daysSince={claim.package.daysSince}
        version={claim.version ?? null}
        onChanged={load}
      />
    </div>
  )
}
