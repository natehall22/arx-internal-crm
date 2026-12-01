'use client'

import { useEffect, useState } from 'react'

import { Button, Card, CardContent, CardHeader, CardTitle, toast } from '@/components/ui'
import { CLAIM_STAGES, CLAIM_STAGE_LABELS, PACKAGE_REMINDER_DAYS_MAX, STEP_DAYS_MAX, STEP_TEXT_MAX, type InsuranceClaimSettings } from '@/lib/insurance-claims/rules'

/**
 * Settings -> Insurance claims (owners, switch `insurance`): the next step and how many days it may take for each stage of a claim,
 * how often to remind about an unanswered depreciation package, and whether homeowners see their claim's stage in the portal.
 * Route /api/admin/insurance-claims; rules lib/insurance-claims/rules.ts.
 */
export default function InsuranceClaimsSettingsCard() {
  const [s, setS] = useState<InsuranceClaimSettings | null>(null)
  const [busy, setBusy] = useState(false)
  // Homeowner emails live in the customer-messages settings (one sender, one set of rules); null = that feature is off or not ours to change.
  const [mail, setMail] = useState<{ claimAcvReceived: boolean; claimDepreciationFiled: boolean } | null>(null)
  const [mailBusy, setMailBusy] = useState(false)

  useEffect(() => {
    void fetch('/api/admin/insurance-claims', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { settings?: InsuranceClaimSettings } | null) => d?.settings && setS(d.settings))
      .catch(() => null)
    void fetch('/api/admin/customer-messages', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { settings?: { claimAcvReceived?: boolean; claimDepreciationFiled?: boolean } } | null) => d?.settings && setMail({ claimAcvReceived: !!d.settings.claimAcvReceived, claimDepreciationFiled: !!d.settings.claimDepreciationFiled }))
      .catch(() => null)
  }, [])

  async function setMailKey(key: 'claimAcvReceived' | 'claimDepreciationFiled', on: boolean) {
    setMailBusy(true)
    const res = await fetch('/api/admin/customer-messages', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customerMessages: { [key]: on } }) }).catch(() => null)
    setMailBusy(false)
    if (!res?.ok) return toast.error('Could not save')
    setMail((m) => (m ? { ...m, [key]: on } : m))
  }

  async function save() {
    if (!s) return
    setBusy(true)
    const res = await fetch('/api/admin/insurance-claims', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nextSteps: s.nextSteps, steps: s.steps, packageReminderDays: s.packageReminderDays, portalShowClaim: s.portalShowClaim, packageEnabled: s.packageEnabled }),
    }).catch(() => null)
    const data = res ? ((await res.json().catch(() => ({}))) as { settings?: InsuranceClaimSettings; error?: string }) : null
    setBusy(false)
    if (!res?.ok || !data?.settings) return toast.error(data?.error || 'Could not save')
    setS(data.settings)
    toast.success('Saved')
  }

  const input = 'min-h-tap rounded-ui border border-surface-line px-3 text-base text-ink'
  return (
    <Card>
      <CardHeader>
        <CardTitle>Insurance claims</CardTitle> {/* roofing-ok: insurance-gated */}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-ui-base text-ink">Each stage has a next step and a number of days to do it, counted from the day the claim entered that stage. Late ones show in Needs you and the morning email. A person can still write their own next step on a claim.</p> {/* roofing-ok: insurance-gated */}
        {!s ? (
          <p className="text-ui-sm text-ink">Loading…</p>
        ) : (
          <>
            <label className="flex min-h-tap items-center gap-3 text-ui-base text-ink">
              <input type="checkbox" className="h-5 w-5" checked={s.nextSteps} onChange={(e) => setS({ ...s, nextSteps: e.target.checked })} />
              {/* roofing-ok: insurance-gated */}
              Show next steps and flag late claims
            </label>
            <div className="flex flex-col gap-3">
              {CLAIM_STAGES.filter((st) => st !== 'fully_collected').map((st) => (
                <div key={st} className="flex flex-col gap-1 rounded-ui border border-surface-line p-3">
                  <span className="text-ui-base font-semibold text-ink">{CLAIM_STAGE_LABELS[st]}</span>
                  <input
                    aria-label={`${CLAIM_STAGE_LABELS[st]} next step`}
                    className={input}
                    value={s.steps[st].step}
                    maxLength={STEP_TEXT_MAX}
                    onChange={(e) => setS({ ...s, steps: { ...s.steps, [st]: { ...s.steps[st], step: e.target.value } } })}
                  />
                  <label className="flex items-center gap-2 text-ui-sm text-ink">
                    Due after
                    <input
                      aria-label={`${CLAIM_STAGE_LABELS[st]} days`}
                      inputMode="numeric"
                      className={`${input} w-20`}
                      value={String(s.steps[st].days)}
                      onChange={(e) => setS({ ...s, steps: { ...s.steps, [st]: { ...s.steps[st], days: Math.min(STEP_DAYS_MAX, Math.max(0, Math.floor(Number(e.target.value.replace(/\D/g, '')) || 0))) } } })}
                    />
                    days (0 = no next step)
                  </label>
                </div>
              ))}
            </div>
            <label className="flex flex-col gap-1">
              <span className="text-ui-base font-semibold text-ink">Remind me about an unanswered depreciation package every (days)</span>
              <input
                inputMode="numeric"
                className={`${input} w-28`}
                value={String(s.packageReminderDays)}
                onChange={(e) => setS({ ...s, packageReminderDays: Math.min(PACKAGE_REMINDER_DAYS_MAX, Math.floor(Number(e.target.value.replace(/\D/g, '')) || 0)) })}
              />
              <span className="text-ui-sm text-ink">0 turns reminders off. They stop once the depreciation is received.</span>
            </label>
            <label className="flex min-h-tap items-center gap-3 text-ui-base text-ink">
              <input type="checkbox" className="h-5 w-5" checked={s.portalShowClaim} onChange={(e) => setS({ ...s, portalShowClaim: e.target.checked })} />
              {/* roofing-ok: insurance-gated */}
              Homeowners see their claim’s stage in the customer portal
            </label>
            {mail ? (
              <div className="flex flex-col gap-1 rounded-ui border border-surface-line p-3">
                <span className="text-ui-base font-semibold text-ink">Emails to the homeowner</span> {/* roofing-ok: insurance-gated */}
                <span className="text-ui-sm text-ink">Short, plain emails from your company. Off until you turn each on. They never mention money.</span>
                <label className="flex min-h-tap items-center gap-3 text-ui-base text-ink">
                  <input type="checkbox" className="h-5 w-5" disabled={mailBusy} checked={mail.claimAcvReceived} onChange={(e) => void setMailKey('claimAcvReceived', e.target.checked)} />
                  {/* roofing-ok: insurance-gated */}
                  When the insurance company’s first payment arrives
                </label>
                <label className="flex min-h-tap items-center gap-3 text-ui-base text-ink">
                  <input type="checkbox" className="h-5 w-5" disabled={mailBusy} checked={mail.claimDepreciationFiled} onChange={(e) => void setMailKey('claimDepreciationFiled', e.target.checked)} />
                  {/* roofing-ok: insurance-gated */}
                  When we ask the insurance company for the remaining payment
                </label>
              </div>
            ) : null}
            <label className="flex min-h-tap items-start gap-3 text-ui-base text-ink">
              <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" checked={s.packageEnabled} onChange={(e) => setS({ ...s, packageEnabled: e.target.checked })} />
              {/* roofing-ok: insurance-gated */}
              <span>Let staff email the depreciation package to the adjuster. Off until you turn it on. Have the wording reviewed first: North Carolina and South Carolina have rules about help with insurance claims.</span>
            </label>
            <Button className="min-h-tap self-start" loading={busy} onClick={() => void save()}>Save</Button>
          </>
        )}
      </CardContent>
    </Card>
  )
}
