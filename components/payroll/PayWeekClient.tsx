'use client'

import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import * as React from 'react'

import { BottomBar } from '@/components/ui/bottom-bar'
import { Button } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { EmptyState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { toast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import { formatDateWeekday, formatMoney } from '@/lib/format'
import { neighbourWeeks, payWeekScreen, plansHeadline, weekHeadline } from '@/lib/payroll-pay-week-view'
import { DEFAULT_TIMEZONE, ymdInZone } from '@/lib/timezone'
import type { PayWeek as PayWeekData, PayWeekLine, PayWeekNeed, PayWeekPerson } from '@/lib/payroll-pay-week'

import AccountingPayCard from './AccountingPayCard'
import PayPreviewCard from './PayPreviewCard'
import JobSplitSheet from './JobSplitSheet'
import PayWeekScheduleSheet from './PayWeekScheduleSheet'
import { AdvancesSection, PayWeekExports, PaySheetButton } from './PayWeekExtras'
import type { ExportChoice } from '@/lib/payroll-provider-export'
import { signedFixAmount } from '@/lib/payroll-format'
import { adjustmentPayTypeLabel, jobLineLabel, streetOf } from '@/lib/payroll-pay-sheet'

/** What GET pay-week returns: the week plus what this viewer may do (only owners approve or change the pay week). */
type PayWeek = PayWeekData & { viewer?: { canApprove: boolean; canEditSchedule: boolean; exportProvider?: ExportChoice | null } }

const API = '/api/admin/payroll/pay-week'

/**
 * One screen for payroll: the week in plain words, then ONE state (fix before approving / who gets paid / nothing to pay), then the
 * one Approve. All numbers come from the server's single calculation; one-time settings sit under "Payroll settings".
 */
export default function PayWeekClient() {
  const params = useSearchParams()
  const periodParam = params.get('period')
  const [week, setWeek] = React.useState<PayWeek | null>(null)
  const [providerOverride, setProvider] = React.useState<ExportChoice | null>(null)
  const provider: ExportChoice | null = providerOverride ?? week?.viewer?.exportProvider ?? null
  const [error, setError] = React.useState<string | null>(null)
  const [open, setOpen] = React.useState<Record<string, boolean>>({})
  const [later, setLater] = React.useState<Record<string, boolean>>({})
  const [confirming, setConfirming] = React.useState(false)
  const [emailIt, setEmailIt] = React.useState(true)
  const [busy, setBusy] = React.useState(false)
  const [help, setHelp] = React.useState(false)
  const [fixing, setFixing] = React.useState(false)
  const [fixDispute, setFixDispute] = React.useState<string | null>(null)
  const [fixUser, setFixUser] = React.useState('')
  const [fixAmount, setFixAmount] = React.useState('')
  /** Money in or out: chosen with two big buttons, so the amount box only ever holds a plain positive number. */
  const [fixDir, setFixDir] = React.useState<'add' | 'take' | null>(null)
  const [fixReason, setFixReason] = React.useState('')
  const [splitJob, setSplitJob] = React.useState<string | null>(null)
  const [scheduleOpen, setScheduleOpen] = React.useState(false)
  const [done, setDone] = React.useState<{ total: number; people: number } | null>(null)
  const [emailing, setEmailing] = React.useState(false)
  const [emailed, setEmailed] = React.useState<{ sent: number; skipped: number; failed: number } | null>(null)
  const [bonusBusy, setBonusBusy] = React.useState(false)

  const load = React.useCallback(async () => {
    setError(null)
    try {
      const r = await fetch(`${API}${periodParam ? `?period=${encodeURIComponent(periodParam)}` : ''}`, { cache: 'no-store' })
      const body = await r.json().catch(() => null)
      if (!r.ok) throw new Error(body?.error || 'Could not load this week')
      setWeek(body as PayWeek)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [periodParam])
  React.useEffect(() => {
    setWeek(null)
    load()
  }, [load])

  const post = async (path: string, payload: unknown) => {
    const r = await fetch(`${API}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
    const body = await r.json().catch(() => ({}))
    if (!r.ok) throw Object.assign(new Error(body?.error || 'Something went wrong'), { code: body?.code })
    return body
  }

  const sendEmails = async (periodId: string) => {
    setEmailing(true)
    try {
      const r = await fetch(`${API}/email`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ periodId }) })
      const body = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(body?.error || 'Could not send the statements')
      setEmailed({ sent: body.sent, skipped: body.skipped, failed: body.failed })
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setEmailing(false)
    }
  }

  const approve = async () => {
    if (!week || busy) return
    setBusy(true)
    try {
      const res = await post('approve', { periodId: week.period.id, expectedTotal: week.totals.amount })
      setConfirming(false)
      setDone({ total: res.total, people: res.people })
      await load()
      if (emailIt) void sendEmails(week.period.id)
    } catch (e) {
      toast.error((e as Error).message)
      // Whatever went wrong, the screen may be stale (changed numbers, already approved by someone else): show the truth.
      setConfirming(false)
      await load()
    } finally {
      setBusy(false)
    }
  }

  const saveFix = async () => {
    if (!week) return
    setBusy(true)
    try {
      const res = fixDispute
        ? await post('dispute', { id: fixDispute, action: 'fix', periodId: week.period.id, amount: signedFixAmount(fixDir, fixAmount), reply: fixReason })
        : await post('adjustment', { periodId: week.period.id, userId: fixUser, amount: signedFixAmount(fixDir, fixAmount), reason: fixReason })
      setFixing(false)
      setFixDispute(null)
      setFixUser('')
      setFixAmount('')
      setFixReason('')
      toast.success(fixDispute ? 'Fixed — the rep can see it' : res.nextWeek ? "Added to next week's check" : 'Added to this week')
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const removeFix = async (id: string) => {
    try {
      const r = await fetch(`${API}/adjustment?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || 'Could not remove it')
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  if (error) return <div className="rounded-ui border border-danger p-4 text-ink">{error} <Button variant="secondary" size="sm" onClick={load}>Try again</Button></div>
  if (!week) return <div className="flex flex-col gap-3"><Skeleton className="h-10 w-2/3" /><Skeleton className="h-40" /><Skeleton className="h-64" /></div>

  const draft = week.state === 'draft'
  // One reading of the week decides the page: approved / fix before approving / ready / nothing to pay (lib/payroll-pay-week-view.ts).
  const screenView = payWeekScreen(week, later)
  const openNeeds = screenView.openNeeds
  // A weekly-minimum question never "waits": it blocks Approve until answered (week.blockedBy).
  const waitingNeeds = openNeeds.filter((n) => n.kind !== 'minimum')
  const missingHours = week.needs.filter((n): n is Extract<PayWeekNeed, { kind: 'hours' }> => n.kind === 'hours')
  const noRateWarnings = week.warnings.filter((w) => w.code === 'clock_no_rate')
  const clockLookWarnings = week.warnings.filter((w) => w.code === 'clock_needs_look')
  const csvHref = `${API}/csv?period=${week.period.id}`
  // The company's date (never the phone's calendar) tells whether this week's payday has already gone by.
  const head = weekHeadline(week, ymdInZone(new Date(), week.period.clock?.timeZone || DEFAULT_TIMEZONE))
  const near = neighbourWeeks(week)
  const peopleWord = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`
  const approveLabel = week.totals.amount > 0 ? `Approve ${formatMoney(week.totals.amount)} for ${peopleWord(week.totals.people)}` : 'Approve this week'

  return (
    <div className="flex flex-col gap-5 pb-40">
      <PageHeader title="Payroll" className="pb-0" />

      {/* The week in plain words, with the weeks either side one tap away. */}
      <nav aria-label="Pay week" className="flex items-center gap-2">
        <WeekArrow id={near.prev} dir="prev" />
        <div className="min-w-0 flex-1 text-center" data-testid="pay-week-headline">
          <p className="text-ui-lg font-semibold text-ink">{head.range}</p>
          <p className="text-ui-base text-ink">{head.payday}</p>
          {head.overdue ? <Badge tone="warning" className="mt-1">Not approved yet</Badge> : null}
          {!draft ? <Badge tone="success" className="mt-1">Approved</Badge> : null}
        </div>
        <WeekArrow id={near.next} dir="next" />
      </nav>

      {done ? (
        <div className="rounded-ui border border-emerald-300 bg-emerald-50 p-4 text-ink" role="status">
          <p className="text-ui-lg font-semibold">Approved: {formatMoney(done.total)} to {peopleWord(done.people)}.</p>
          {emailing ? <p className="text-ui-base">Emailing statements…</p> : emailed ? <p className="text-ui-base">Statements emailed: {emailed.sent}{emailed.skipped ? ` · not emailed (no address or inactive): ${emailed.skipped}` : ''}{emailed.failed ? ` · failed: ${emailed.failed}` : ''}.</p> : null}
        </div>
      ) : null}

      {screenView.state === 'fix' ? (
        <section className="look-card rounded-ui border border-amber-400 bg-amber-50 text-ink" aria-labelledby="needs-h" data-testid="pay-week-fix">
          <div className="px-4 pt-4">
            <h2 id="needs-h" className="text-ui-lg font-semibold text-ink">{screenView.showApprove ? 'Fix before approving' : 'Needs a fix'}</h2>
            {screenView.showApprove ? <p className="text-ui-base text-ink">Skipped items wait for next week.</p> : null}
          </div>
          <ul className="mt-2 divide-y divide-amber-200">
            {openNeeds.map((n, i) => (
              <li key={i} className="px-4 py-4"><Need n={n} onHours={async (userId, hrs) => { try { await post('hours', { periodId: week.period.id, userId, regularHours: hrs }); toast.success('Hours added'); await load() } catch (e) { toast.error((e as Error).message) } }} onBonus={async (id) => { if (bonusBusy) return; setBonusBusy(true); try { await post('bonus', { id, periodId: week.period.id, action: 'approve' }); await load() } catch (e) { toast.error((e as Error).message) } finally { setBonusBusy(false) } }} onLater={(id) => setLater((l) => ({ ...l, [id]: true }))} onReply={async (id, reply) => { try { await post('dispute', { id, action: 'reply', reply }); toast.success('Sent'); await load() } catch (e) { toast.error((e as Error).message) } }} onDisputeFix={(d) => { setFixDispute(d.id); setFixUser(d.userId); setFixAmount(''); setFixDir(null); setFixReason(''); setFixing(true) }} onMinimum={async (userId, met) => { try { await post('minimum', { periodId: week.period.id, userId, met }); await load() } catch (e) { toast.error((e as Error).message) } }} /></li>
            ))}
            {week.warnings.map((w, i) => (
              <li key={`w${i}`} className="flex flex-col gap-2 px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-ui-base text-ink">{w.text}</p>
                {w.href ? <Button asChild variant="secondary" size="sm" className="self-start sm:self-auto"><Link href={w.href}>{w.linkText ?? 'Set the pay rate'}</Link></Button> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {draft && Object.keys(later).length ? <p className="text-ui-sm text-ink">Skipped bonuses wait for next week.</p> : null}

      {week.people.length === 0 ? (
        <div className="look-card rounded-ui border border-surface-line bg-surface px-4 py-8 text-center" data-testid="pay-week-nothing">
          <p className="text-ui-lg font-semibold text-ink">{draft ? 'Nothing to pay this week' : 'Nothing was paid this week'}</p>
          <p className="mx-auto mt-1 max-w-sm text-ui-base text-ink">No job is ready to pay and no hours or bonuses are in.</p>
        </div>
      ) : (
        <section aria-labelledby="pay-h">
          <h2 id="pay-h" className="sr-only">Who gets paid</h2>
          <Tabs defaultValue="people">
            <TabsList>
              <TabsTrigger value="people">By person</TabsTrigger>
              <TabsTrigger value="jobs">By job</TabsTrigger>
            </TabsList>
            <TabsContent value="people" className="pt-3">
              <div className="look-card rounded-ui border border-surface-line bg-surface">
                {week.people.map((p) => <Person key={p.userId} p={p} open={!!open[p.userId]} toggle={() => setOpen((o) => ({ ...o, [p.userId]: !o[p.userId] }))} onRemove={draft ? removeFix : undefined} onChange={draft ? (_pp, l) => { if (l.jobId) setSplitJob(l.jobId) } : undefined} />)}
                {!draft ? (
                  <div className="flex items-center justify-between gap-3 border-t-2 border-surface-line px-4 py-3">
                    <span className="font-semibold text-ink">Total paid</span>
                    <span className="text-ui-lg font-bold tabular-nums text-ink">{formatMoney(week.totals.amount)}</span>
                  </div>
                ) : null}
              </div>
            </TabsContent>
            <TabsContent value="jobs" className="pt-3">
              {week.jobs.length === 0 ? <EmptyState title="No jobs this week" body="Everything this week is hours, bonuses or fixes." /> : (
                <div className="look-card rounded-ui border border-surface-line bg-surface">
                  {week.jobs.map((j) => (
                    <div key={j.jobId} className="border-b border-surface-line p-4 last:border-b-0">
                      <div className="flex items-baseline justify-between gap-3">
                        <Link href={`/ops/jobs/${j.jobId}`} className="inline-flex min-h-tap items-center font-semibold text-ink underline underline-offset-2">Job {j.jobNumber}</Link>
                        <span className="tabular-nums font-semibold text-ink">{formatMoney(j.total)}</span>
                      </div>
                      <p className="break-words text-ui-sm text-ink-muted">{[j.customer, streetOf(j.address)].filter(Boolean).join(' · ')}{j.customer || j.address ? ' · ' : ''}sale amount (before tax) {formatMoney(j.commissionBase)}</p>
                      {draft ? <button type="button" onClick={() => setSplitJob(j.jobId)} className="min-h-tap text-ui-base font-semibold text-brand-700 underline underline-offset-2">Change who gets what</button> : null}
                      <ul className="mt-2 flex flex-col gap-1">
                        {j.paid.map((x, i) => (
                          <li key={i} className="flex justify-between gap-3 text-ui-base">
                            <span className="min-w-0 text-ink">{x.name} <span className="text-ink-muted">· {x.roleLabel}</span><span className="block text-ui-sm text-ink-muted">{x.math}</span></span>
                            <span className="shrink-0 tabular-nums text-ink">{formatMoney(x.amount)}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </TabsContent>
          </Tabs>
        </section>
      )}

      {!draft ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" loading={emailing} onClick={() => sendEmails(week.period.id)}>Email statements{emailed ? ' again' : ''}</Button>
        </div>
      ) : null}
      {/* An approved week shows where the approved-pay email stands (sent / resend); an open week keeps it under Payroll settings. */}
      {!draft ? <AccountingPayCard periodId={week.period.id} approved refreshKey={week.state} /> : null}

      {draft && week.waiting.length > 0 ? (
        <section aria-labelledby="wait-h">
          <h2 id="wait-h" className="text-ui-lg font-semibold text-ink">Not ready yet</h2>
          <p className="mb-2 text-ui-base text-ink">These jobs pay in the week they are ready.</p>
          <div className="look-card rounded-ui border border-surface-line bg-surface">
            {week.waiting.map((w) => (
              <div key={w.jobId} className="flex items-start justify-between gap-3 border-b border-surface-line p-4 last:border-b-0">
                <div className="min-w-0">
                  <Link href={`/ops/jobs/${w.jobId}`} className="inline-flex min-h-tap items-center font-semibold text-ink underline underline-offset-2">Job {w.jobNumber}</Link>
                  <span className="text-ink-muted"> · {w.address}</span>
                  <p className="text-ui-base text-ink">{w.reason}</p>
                  {w.who.length ? <p className="text-ui-sm text-ink-muted">{w.who.map((x) => `${x.name} ${formatMoney(x.estimate)}`).join(' · ')}</p> : null}
                  <button type="button" onClick={() => setSplitJob(w.jobId)} className="min-h-tap text-ui-base font-semibold text-brand-700 underline underline-offset-2">Change who gets what</button>
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {week.nextWeek && week.nextWeek.fixes.length > 0 ? (
        <section aria-labelledby="nextfix-h">
          <h2 id="nextfix-h" className="mb-2 text-ui-lg font-semibold text-ink">Fixes on next week&apos;s check ({formatDateWeekday(week.nextWeek.payDate)})</h2>
          <div className="look-card rounded-ui border border-surface-line bg-surface">
            {week.nextWeek.fixes.map((f) => (
              <div key={f.id} className="flex items-start justify-between gap-3 border-b border-surface-line p-4 last:border-b-0">
                <div className="min-w-0"><p className="font-semibold text-ink">{f.name}</p><p className="text-ui-base text-ink-muted">{f.reason}</p></div>
                <span className={cn('shrink-0 tabular-nums font-semibold text-ink', f.amount < 0 && 'text-danger')}>{f.amount > 0 ? '+' : ''}{formatMoney(f.amount)}</span>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {draft ? <PayPreviewCard periodId={week.period.id} people={week.people} refreshKey={`${week.state}:${week.totals.amount}`} /> : null}

      <AdvancesSection advances={week.advances ?? []} directory={week.directory} canEdit={!!week.viewer?.canApprove} draft={draft} onChanged={load} />

      {/* Secondary tools, together and below the work: pay sheets, exports, a one-off fix. */}
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => { setFixAmount(''); setFixDir(null); setFixing(true) }}>Fix a mistake</Button>
          <PaySheetButton periodId={week.period.id} draft={draft} />
          <PayWeekExports periodId={week.period.id} draft={draft} provider={provider} canEditCodes={!!week.viewer?.canEditSchedule} csvHref={csvHref} onHelp={() => setHelp(true)} onProviderChanged={setProvider} />
        </div>
        {!draft ? <p className="mt-1 text-ui-sm text-ink">This week is approved and stays as it is. A fix goes on next week&apos;s check.</p> : null}
      </div>

      {/* One-time settings: out of the way, one tap to open. */}
      <details className="group rounded-ui border border-surface-line bg-surface" data-testid="payroll-settings">
        <summary className="flex min-h-tap cursor-pointer list-none items-center justify-between gap-3 px-4 py-2 text-ui-base font-semibold text-ink">
          Payroll settings
          <span aria-hidden className="text-ink transition-transform group-open:rotate-90">›</span>
        </summary>
        <div className="flex flex-col gap-3 border-t border-surface-line p-4">
          <div>
            <p className="text-ui-sm font-semibold text-ink">Pay week</p>
            <p className="text-ui-base text-ink">
              {week.schedule.words}
              {week.viewer?.canEditSchedule ? <> · <button type="button" onClick={() => setScheduleOpen(true)} className="min-h-tap font-semibold text-brand-700 underline underline-offset-2">Change</button></> : null}
            </p>
          </div>
          {draft ? <AccountingPayCard periodId={week.period.id} approved={false} refreshKey={week.state} className="border-0 p-0" /> : null}
        </div>
      </details>

      {screenView.showApprove ? (
        <BottomBar nav inlineAt="never">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-1">
            {week.viewer?.canApprove ? (
              <Button size="md" className="min-h-[3.5rem] w-full text-ui-lg" disabled={!week.canApprove} onClick={() => setConfirming(true)}>{approveLabel}</Button>
            ) : (
              <p className="flex min-h-[3.5rem] w-full items-center justify-center rounded-ui border border-surface-line bg-surface-subtle px-3 text-center text-ui-lg font-semibold text-ink">{formatMoney(week.totals.amount)} for {peopleWord(week.totals.people)} · an owner approves</p>
            )}
            {week.blockedBy ? <p className="text-center text-ui-base font-semibold text-ink" role="status">{week.blockedBy.text}</p> : null}
            {waitingNeeds.length ? <p className="text-center text-ui-sm text-ink">{waitingNeeds.length} item{waitingNeeds.length > 1 ? 's' : ''} above not done — {waitingNeeds.length > 1 ? 'they wait' : 'it waits'} for next week.</p> : null}
            {week.totals.amount <= 0 && week.canApprove ? <p className="text-center text-ui-sm text-ink">No money goes out. Approving records the week.</p> : null}
          </div>
        </BottomBar>
      ) : null}

      <Dialog open={confirming} onOpenChange={(o) => { if (!busy) setConfirming(o) }}>
        <DialogContent title={`Approve ${formatMoney(week.totals.amount)}?`} description={`This pays ${week.totals.people} ${week.totals.people === 1 ? 'person' : 'people'} on ${formatDateWeekday(week.period.payDate)}. An approved week never reopens: a mistake is fixed on next week's check.`}>
          {week.backlog.jobs > 0 ? (
            <p className="rounded-ui border border-amber-400 bg-amber-50 p-3 text-ui-base text-ink"><b>Includes {formatMoney(week.backlog.amount)} for {week.backlog.jobs} job{week.backlog.jobs > 1 ? 's' : ''} that finished before {formatDateWeekday(week.backlog.since)}</b> — nothing has paid {week.backlog.jobs > 1 ? 'them' : 'it'} yet. Make sure that is right.</p>
          ) : null}
          {missingHours.length ? (
            <p className="rounded-ui border border-danger bg-red-50 p-3 text-ui-base text-ink"><b>No hours entered for {missingHours.map((n) => n.name).join(', ')}.</b> They are paid nothing for hours this week. Hours added later go on next week&apos;s check as a fix.</p>
          ) : null}
          {noRateWarnings.length ? (
            <div className="rounded-ui border border-amber-400 bg-amber-50 p-3 text-ui-base text-ink">
              <ul className="space-y-1">{noRateWarnings.map((w, i) => <li key={i}>{w.text}</li>)}</ul>
              <Link href="/admin/comp-plans" className="font-semibold text-brand-700 underline">Set the pay rate</Link>
            </div>
          ) : null}
          {clockLookWarnings.length ? (
            <div className="rounded-ui border border-amber-400 bg-amber-50 p-3 text-ui-base text-ink">
              <ul className="space-y-1">{clockLookWarnings.map((w, i) => <li key={i}>{w.text}</li>)}</ul>
              <Link href="/admin/time" className="font-semibold text-brand-700 underline">Check them</Link>
            </div>
          ) : null}
          <label className="flex min-h-tap items-center gap-3 text-ui-base text-ink">
            <input type="checkbox" checked={emailIt} onChange={(e) => setEmailIt(e.target.checked)} className="h-5 w-5" />
            Email each person their statement
          </label>
          {week.waiting.length ? <p className="text-ui-sm text-ink-muted">{week.waiting.length} job{week.waiting.length > 1 ? 's' : ''} wait for next week.</p> : null}
          <DialogFooter>
            <Button variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>Not yet</Button>
            <Button loading={busy} onClick={approve}>{missingHours.length ? 'Approve without those hours' : `Approve ${formatMoney(week.totals.amount)}`}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={fixing} onOpenChange={(o) => { setFixing(o); if (!o) setFixDispute(null) }}>
        <DialogContent title="Fix a mistake" description={draft ? "This adds a line to this week's check." : "This week is paid and never changes, so the fix goes on next week's check."}>
          <label className="flex flex-col gap-1.5 text-ui-sm font-semibold text-ink">Who
            <select value={fixUser} disabled={!!fixDispute} onChange={(e) => setFixUser(e.target.value)} className="min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 text-ui-base text-ink">
              <option value="">Choose a person</option>
              {week.directory.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
          <div role="radiogroup" aria-label="Add money or take money back" className="grid grid-cols-2 gap-2">
            {([['add', 'Add money'], ['take', 'Take money back']] as const).map(([dir, label]) => (
              <button key={dir} type="button" role="radio" aria-checked={fixDir === dir} onClick={() => setFixDir(dir)} className={`min-h-tap rounded-ui border px-3 text-ui-base font-semibold ${fixDir === dir ? 'border-brand-700 bg-brand-700 text-white' : 'border-surface-line bg-surface text-ink'}`}>{label}</button>
            ))}
          </div>
          <label className="flex flex-col gap-1.5 text-ui-sm font-semibold text-ink">Amount
            <Input type="number" inputMode="decimal" step="0.01" min="0" value={fixAmount} onChange={(e) => setFixAmount(e.target.value.replace('-', ''))} placeholder="e.g. 322" />
          </label>
          <label className="flex flex-col gap-1.5 text-ui-sm font-semibold text-ink">Why
            <Input value={fixReason} onChange={(e) => setFixReason(e.target.value)} placeholder="e.g. Closed 26-0129 alone — no split" maxLength={300} />
          </label>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setFixing(false)}>Cancel</Button>
            <Button loading={busy} disabled={!fixUser || !fixDir || !fixReason.trim() || !(Number(fixAmount) > 0)} onClick={saveFix}>Add the fix</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {draft ? <JobSplitSheet periodId={week.period.id} jobId={splitJob} onClose={() => setSplitJob(null)} onSaved={load} /> : null}
      <PayWeekScheduleSheet open={scheduleOpen} onClose={() => setScheduleOpen(false)} onSaved={load} />

      <Dialog open={help} onOpenChange={setHelp}>
        <DialogContent title="How this is calculated">
          <div className="flex flex-col gap-2 text-ui-base text-ink">
            <p>Each job pays once, in the first week it is installed, paid in full and has no cost under review.</p>
            <p>The base is the signed contract plus change orders, minus sales tax. Each person&apos;s percentage comes from their pay plan; inspection, self-generated and manager lines are added the same way.</p>
            <p>All sales commission on a job together can&apos;t go over 18% of the base. If it would, every line is reduced a little and the line says so.</p>
            <p>A job that isn&apos;t ready appears under &ldquo;Waiting&rdquo; with the reason, and pays in the week it clears.</p>
            <p>Some pay plans have a weekly minimum: the person gets the greater of that amount or their commission for the week, never both. It shows as its own line.</p>
            <p>To change who gets what on a job, tap &ldquo;Change who gets what&rdquo;: type each person&apos;s share, add or take people off, say why. It saves as one change and is kept in the history.</p>
            <p>The total on the Approve button is exactly what Approve pays. An approved week is never reopened.</p>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** ‹ › to the week before / after; an empty square keeps the headline centred when there is none. */
function WeekArrow({ id, dir }: { id: string | null; dir: 'prev' | 'next' }) {
  const label = dir === 'prev' ? 'Previous week' : 'Next week'
  const box = 'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-ui text-ui-xl'
  if (!id) return <span aria-hidden className={box} />
  return <Link href={`/admin/payroll?period=${id}`} aria-label={label} className={cn(box, 'border border-surface-line bg-surface font-semibold text-ink')}>{dir === 'prev' ? '‹' : '›'}</Link>
}

function Person({ p, open, toggle, onChange, onRemove }: { p: PayWeekPerson; open: boolean; toggle: () => void; onChange?: (p: PayWeekPerson, l: PayWeekLine) => void; onRemove?: (id: string) => void }) {
  return (
    <div className="border-b border-surface-line last:border-b-0">
      <button type="button" onClick={toggle} aria-expanded={open} className="flex min-h-[4rem] w-full items-center gap-3 px-4 py-3 text-left">
        <span aria-hidden className={cn('text-ink-muted transition-transform', open && 'rotate-90')}>›</span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold text-ink">{p.name}</span>
          <span className="block text-ui-sm text-ink-muted">{p.roleLabel}</span>
        </span>
        <span className="shrink-0 text-right text-ui-lg font-bold tabular-nums text-ink">{p.hoursMissing ? <><Badge tone="warning" className="mr-2">Hours missing</Badge>{p.total > 0 ? formatMoney(p.total) : null}</> : formatMoney(p.total)}</span>
      </button>
      {open ? (
        <ul className="px-4 pb-3 pl-10">
          {p.lines.length === 0 ? <li className="py-2 text-ui-base text-ink-muted">Nothing this week yet.</li> : null}
          {p.lines.map((l, i) => (
            <li key={i} className="flex items-start justify-between gap-3 border-t border-dashed border-surface-line py-2">
              <span className="min-w-0 break-words">
                <Badge tone="neutral" className="mr-1.5">{l.kind === 'Adjustment' ? (l.jobId ? adjustmentPayTypeLabel({ kind: l.adjustmentKind ?? 'fix', jobId: l.jobId, amount: l.amount }, {}) : 'Fix') : l.kind}</Badge>
                <span className="break-words text-ui-base text-ink">{(l.jobId ? jobLineLabel(l) : '') || l.what}</span>
                <span className="block text-ui-sm text-ink-muted">{l.math}</span>
              </span>
              <span className="shrink-0 text-right">
                <span className={cn('block tabular-nums text-ui-base font-semibold text-ink', l.amount < 0 && 'text-danger')}>{formatMoney(l.amount)}</span>
                {onRemove && l.kind === 'Adjustment' && l.adjustmentId ? <button type="button" onClick={() => onRemove(l.adjustmentId!)} className="min-h-tap text-ui-sm font-semibold text-brand-700 underline underline-offset-2">Remove</button> : null}
                {onChange && l.kind === 'Commission' && l.jobId && l.participantRole ? <button type="button" onClick={() => onChange(p, l)} className="min-h-tap text-ui-sm font-semibold text-brand-700 underline underline-offset-2">Change</button> : null}
              </span>
            </li>
          ))}
          {p.raw < 0 ? <li className="py-2 text-ui-sm text-ink-muted">The check can&apos;t go below $0. {formatMoney(-p.raw)} is carried to next week as a balance when you approve.</li> : null}
        </ul>
      ) : null}
    </div>
  )
}

function Need({ n, onHours, onBonus, onLater, onReply, onDisputeFix, onMinimum }: { n: PayWeekNeed; onHours: (userId: string, hours: number) => void; onBonus: (id: string) => void; onLater: (id: string) => void; onReply: (id: string, reply: string) => void; onDisputeFix: (d: Extract<PayWeekNeed, { kind: 'dispute' }>) => void; onMinimum: (userId: string, met: boolean) => void }) {
  const [reply, setReply] = React.useState('')
  const [replying, setReplying] = React.useState(false)
  const [hrs, setHrs] = React.useState('')
  if (n.kind === 'hours') {
    return (
      <div>
        <p className="font-semibold text-ink">Hours for {n.name}</p>
        <p className="text-ui-base text-ink-muted">No hours entered this week. {formatMoney(n.rate)}/hr.</p>
        <div className="mt-2 flex items-center gap-2">
          <Input type="number" inputMode="decimal" min={0} max={120} step="0.25" value={hrs} onChange={(e) => setHrs(e.target.value)} placeholder="Hours" aria-label={`Hours for ${n.name}`} className="w-28" />
          <Button disabled={hrs === '' || Number(hrs) < 0} onClick={() => onHours(n.userId, Number(hrs))}>Add</Button>
        </div>
      </div>
    )
  }
  if (n.kind === 'bonus') {
    return (
      <div>
        <p className="font-semibold text-ink">Bonus for {n.name}: {formatMoney(n.amount)}</p>
        <p className="text-ui-base text-ink-muted">{n.what}{n.fromWeek ? ` (earned the week ending ${formatDateWeekday(n.fromWeek)}; it can't be paid there, so it goes on this check)` : ''}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button onClick={() => onBonus(n.id)}>Yes, pay it</Button>
          <Button variant="secondary" onClick={() => onLater(n.id)}>Not now</Button>
        </div>
      </div>
    )
  }
  if (n.kind === 'minimum') {
    return (
      <div>
        <p className="font-semibold text-ink">Did {n.name} meet this week&apos;s requirements?</p>
        <p className="text-ui-base text-ink-muted">Their plan pays the greater of {formatMoney(n.minimum)} or commission. Commission this week: {formatMoney(n.commission)}.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button onClick={() => onMinimum(n.userId, true)}>Yes — pay {formatMoney(n.minimum)}</Button>
          <Button variant="secondary" onClick={() => onMinimum(n.userId, false)}>No — commission only</Button>
        </div>
      </div>
    )
  }
  if (n.kind === 'plans') {
    const h = plansHeadline(n)
    return (
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="font-semibold text-ink">{h.text}</p>
          {h.names.length ? <p className="text-ui-base text-ink">{h.names.join(', ')}</p> : null}
        </div>
        <Button asChild variant="secondary" size="sm" className="self-start sm:self-auto"><Link href={n.href}>Choose a plan</Link></Button>
      </div>
    )
  }
  if (n.kind === 'dispute') {
    return (
      <div>
        <p className="font-semibold text-ink">{n.name} says something&apos;s wrong</p>
        <p className="text-ui-base text-ink-muted">{n.label}: “{n.message}”</p>
        {replying ? (
          <div className="mt-2 flex flex-col gap-2">
            <Input value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Your reply" aria-label="Your reply" maxLength={500} />
            <div className="flex gap-2"><Button disabled={!reply.trim()} onClick={() => onReply(n.id, reply)}>Send reply</Button><Button variant="secondary" onClick={() => setReplying(false)}>Cancel</Button></div>
          </div>
        ) : (
          <div className="mt-2 flex flex-wrap gap-2">
            <Button onClick={() => onDisputeFix(n)}>Add a fix</Button>
            <Button variant="secondary" onClick={() => setReplying(true)}>Reply</Button>
          </div>
        )}
      </div>
    )
  }
  return (
    <div>
      <p className="font-semibold text-ink">{n.text}</p>
      <p className="text-ui-base text-ink-muted">Job {n.jobNumbers.join(', ')}</p>
    </div>
  )
}
