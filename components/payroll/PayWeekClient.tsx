'use client'

import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import * as React from 'react'

import { BottomBar } from '@/components/ui/bottom-bar'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { PageHeader } from '@/components/ui/page-header'
import { StatTiles } from '@/components/ui/stat-tiles'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { EmptyState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { toast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import { formatDatesInText, formatDateWeekday, formatMoney, formatPrice } from '@/lib/format'
import type { PayWeek as PayWeekData, PayWeekLine, PayWeekNeed, PayWeekPerson } from '@/lib/payroll-pay-week'

import { PaidAsAsk, PaidAsDialog, PaidAsTag, PaidAsTotals } from './PaidAsEditor'
import AccountingPayCard from './AccountingPayCard'
import PayPreviewCard from './PayPreviewCard'
import JobSplitSheet from './JobSplitSheet'
import PayWeekScheduleSheet from './PayWeekScheduleSheet'
import { AdvancesSection, PayWeekExports, PaySheetButton } from './PayWeekExtras'
import { HOURLY_1099_NOTE, NOT_SET, PAID_AS_LABEL, type PaidAs } from '@/lib/paid-as'
import type { WeekPaidAs } from '@/lib/paid-as-db'
import type { ExportChoice } from '@/lib/payroll-provider-export'
import { signedFixAmount } from '@/lib/payroll-format'
import { adjustmentPayTypeLabel, jobLineLabel, streetOf } from '@/lib/payroll-pay-sheet'

/** What GET pay-week returns: the week plus what this viewer may do (only owners approve or change the pay week). */
type PayWeek = PayWeekData & { paidAs?: WeekPaidAs; viewer?: { canApprove: boolean; canEditSchedule: boolean; exportProvider?: ExportChoice | null } }

const API = '/api/admin/payroll/pay-week'

/** One screen for payroll: Needs you → people → waiting → Approve. All numbers come from the server's single calculation. */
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

  const [paidAsFilter, setPaidAsFilter] = React.useState<PaidAs | 'none' | null>(null)
  const [paidAsPerson, setPaidAsPerson] = React.useState<{ id: string; name: string } | null>(null)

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

  if (error) return <Card className="border-danger p-4">{error} <Button variant="secondary" size="sm" onClick={load}>Try again</Button></Card>
  if (!week) return <div className="flex flex-col gap-3"><Skeleton className="h-10 w-2/3" /><Skeleton className="h-40" /><Skeleton className="h-64" /></div>

  const draft = week.state === 'draft'
  const openNeeds = week.needs.filter((n) => !(n.kind === 'bonus' && later[n.id]))
  const missingHours = week.needs.filter((n): n is Extract<PayWeekNeed, { kind: 'hours' }> => n.kind === 'hours')
  const noRateWarnings = week.warnings.filter((w) => w.code === 'clock_no_rate')
  const clockLookWarnings = week.warnings.filter((w) => w.code === 'clock_needs_look')
  const paidAs = week.paidAs?.ready ? week.paidAs : null
  // A filter whose type is gone (everyone was set) shows the whole list again.
  const filter = paidAs?.totals.some((t) => (t.paidAs ?? 'none') === paidAsFilter) ? paidAsFilter : null
  const shownPeople = filter && paidAs ? week.people.filter((p) => (paidAs.types[p.userId] ?? 'none') === filter) : week.people
  const csvHref = `${API}/csv?period=${week.period.id}`
  const hasNeeds = draft && (openNeeds.length > 0 || week.warnings.length > 0)
  /** Why the Approve button is off, when the server gave no sentence of its own. */
  const offWhy = week.blockedBy?.text ?? (draft && !week.canApprove && week.viewer?.canApprove ? 'Nothing to approve yet.' : null)

  return (
    <div className="flex flex-col gap-4 pb-32 md:pb-20">
      <PageHeader
        title="Pay this week"
        subtitle={`${formatDateWeekday(week.period.weekStart)} – ${formatDateWeekday(week.period.weekEnding)} · Payday ${formatDateWeekday(week.period.payDate)}`}
        meta={!draft ? <Badge tone="success">Approved</Badge> : undefined}
        actions={(
          <>
            {!draft ? <Button variant="secondary" size="sm" loading={emailing} onClick={() => sendEmails(week.period.id)}>Email statements{emailed ? ' again' : ''}</Button> : null}
            <PaySheetButton periodId={week.period.id} draft={draft} />
            <PayWeekExports periodId={week.period.id} draft={draft} provider={provider} canEditCodes={!!week.viewer?.canEditSchedule} csvHref={csvHref} onHelp={() => setHelp(true)} onProviderChanged={setProvider} />
          </>
        )}
        className="pb-0"
      />

      {/* The numbers the server already computed (one calculation): nothing is re-added here. */}
      <StatTiles
        // Phone: two by two, with Needs you (last on a computer) first.
        className={draft ? 'max-sm:[&>*:last-child]:order-first' : undefined}
        tiles={[
          { key: 'total', label: draft ? 'Total to pay' : 'Total paid', value: formatMoney(week.totals.amount) },
          { key: 'people', label: 'People', value: week.totals.people },
          ...(draft ? [
            { key: 'waiting', label: 'Waiting', value: week.waiting.length, hint: 'not on this check' },
            { key: 'needs', label: 'Needs you', value: openNeeds.length, tone: openNeeds.length > 0 ? 'warn' as const : 'neutral' as const, href: openNeeds.length > 0 ? '#needs-h' : undefined },
          ] : []),
        ]}
      />

      {done ? (
        <div className="rounded-card border border-emerald-300 bg-emerald-50 p-4 text-ink" role="status">
          <p className="text-ui-lg font-semibold">Approved: {formatMoney(done.total)} to {done.people} {done.people === 1 ? 'person' : 'people'}.</p>
          {emailing ? <p className="text-ui-base">Emailing statements…</p> : emailed ? <p className="text-ui-base">Statements emailed: {emailed.sent}{emailed.skipped ? ` · not emailed (no address or inactive): ${emailed.skipped}` : ''}{emailed.failed ? ` · failed: ${emailed.failed}` : ''}.</p> : null}
        </div>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_23rem] lg:grid-rows-[auto_1fr]">
      {hasNeeds ? (
        <section className="scroll-mt-4 overflow-hidden rounded-card border border-amber-400 bg-amber-50 text-ink shadow-card lg:col-start-2 lg:row-start-1" aria-labelledby="needs-h">
          <h2 id="needs-h" className="px-4 pt-3 text-ui-lg font-semibold text-ink">{openNeeds.length ? `Needs you (${openNeeds.length})` : 'Check these'}</h2>
          <ul className="divide-y divide-amber-200">
            {openNeeds.map((n, i) => (
              <li key={i} className="px-4 py-3"><Need n={n} onHours={async (userId, hrs) => { try { await post('hours', { periodId: week.period.id, userId, regularHours: hrs }); toast.success('Hours added'); await load() } catch (e) { toast.error((e as Error).message) } }} onBonus={async (id) => { if (bonusBusy) return; setBonusBusy(true); try { await post('bonus', { id, periodId: week.period.id, action: 'approve' }); await load() } catch (e) { toast.error((e as Error).message) } finally { setBonusBusy(false) } }} onLater={(id) => setLater((l) => ({ ...l, [id]: true }))} onReply={async (id, reply) => { try { await post('dispute', { id, action: 'reply', reply }); toast.success('Sent'); await load() } catch (e) { toast.error((e as Error).message) } }} onDisputeFix={(d) => { setFixDispute(d.id); setFixUser(d.userId); setFixAmount(''); setFixDir(null); setFixReason(''); setFixing(true) }} onMinimum={async (userId, met) => { try { await post('minimum', { periodId: week.period.id, userId, met }); await load() } catch (e) { toast.error((e as Error).message) } }} /></li>
            ))}
            {week.warnings.map((w, i) => (
              <li key={`w${i}`} className="px-4 py-3 text-ui-base text-ink">{formatDatesInText(w.text)}{w.href ? <> <Link href={w.href} className="font-semibold text-brand-700 underline">{w.linkText ?? 'Set the pay rate'}</Link></> : null}</li>
            ))}
          </ul>
          {Object.keys(later).length ? <p className="px-4 pb-3 text-ui-sm text-ink-muted">Skipped bonuses wait for next week.</p> : null}
        </section>
      ) : null}

        <div className="flex min-w-0 flex-col gap-4 lg:col-start-1 lg:row-span-2 lg:row-start-1">
      <Tabs defaultValue="people">
        <TabsList>
          <TabsTrigger value="people">By person ({week.people.length})</TabsTrigger>
          <TabsTrigger value="jobs">By job ({week.jobs.length})</TabsTrigger>
        </TabsList>
        <TabsContent value="people" className="pt-3">
          {paidAs ? <PaidAsAsk ask={paidAs.ask} today={week.period.weekEnding} onSaved={load} /> : null}
          {paidAs ? <PaidAsTotals week={paidAs} value={filter} onChange={setPaidAsFilter} /> : null}
          {!filter && week.people.length !== week.totals.people ? <p className="mb-2 text-ui-base text-ink">{peopleCounted(week.people, week.totals.people, draft)}</p> : null}
          {week.people.length === 0 ? <EmptyState title="Nothing to pay this week" body="No job is ready to pay and no hours or bonuses are in." /> : (
            <Card className="overflow-hidden">
              {shownPeople.map((p) => <Person key={p.userId} p={p} paidAs={paidAs ? paidAs.types[p.userId] ?? null : undefined} onPaidAs={() => setPaidAsPerson({ id: p.userId, name: p.name })} draft={draft} leftAfter={owedAfter(week.advances ?? [], p.userId)} open={!!open[p.userId]} toggle={() => setOpen((o) => ({ ...o, [p.userId]: !o[p.userId] }))} onRemove={draft ? removeFix : undefined} onChange={draft ? (_pp, l) => { if (l.jobId) setSplitJob(l.jobId) } : undefined} />)}
            </Card>
          )}
        </TabsContent>
        <TabsContent value="jobs" className="pt-3">
          {week.jobs.length === 0 ? <EmptyState title="No jobs in this week" /> : (
            <Card className="overflow-hidden">
              {week.jobs.map((j) => (
                <div key={j.jobId} className="border-b border-surface-line px-4 py-3 last:border-b-0">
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
            </Card>
          )}
        </TabsContent>
      </Tabs>

      {week.nextWeek && week.nextWeek.fixes.length > 0 ? (
        <section aria-labelledby="nextfix-h">
          <h2 id="nextfix-h" className="mb-2 text-ui-lg font-semibold text-ink">Fixes on next week&apos;s check ({formatDateWeekday(week.nextWeek.payDate)})</h2>
          <Card className="overflow-hidden">
            {week.nextWeek.fixes.map((f) => (
              <div key={f.id} className="flex items-start justify-between gap-3 border-b border-surface-line p-4 last:border-b-0">
                <div className="min-w-0"><p className="font-semibold text-ink">{f.name}</p><p className="text-ui-base text-ink-muted">{formatDatesInText(f.reason)}</p></div>
                <span className={cn('shrink-0 tabular-nums font-semibold text-ink', f.amount < 0 && 'text-danger')}>{f.amount > 0 ? '+' : ''}{formatMoney(f.amount)}</span>
              </div>
            ))}
          </Card>
        </section>
      ) : null}

        </div>

        <div className={cn('flex min-w-0 flex-col gap-4 lg:col-start-2', hasNeeds ? 'lg:row-start-2' : 'lg:row-span-2 lg:row-start-1')}>
          {draft && week.waiting.length > 0 ? <Waiting waiting={week.waiting} onChange={setSplitJob} /> : null}

          <Card className="divide-y divide-surface-line">
            <div className="flex items-center justify-between gap-3 px-4 py-2">
              <PayWeekWords words={week.schedule.words} />
              {week.viewer?.canEditSchedule ? <button type="button" onClick={() => setScheduleOpen(true)} className="min-h-tap min-w-tap shrink-0 text-ui-sm font-semibold text-brand-700 underline underline-offset-2">Change</button> : null}
            </div>
            {draft ? <PayPreviewCard periodId={week.period.id} people={week.people} refreshKey={`${week.state}:${week.totals.amount}`} /> : null}
            <AccountingPayCard periodId={week.period.id} approved={!draft} refreshKey={week.state} />
          </Card>

          <AdvancesSection advances={week.advances ?? []} directory={week.directory} canEdit={!!week.viewer?.canApprove} draft={draft} onChanged={load} />

          <div>
            <Button variant="secondary" className="w-full" onClick={() => { setFixAmount(''); setFixDir(null); setFixing(true) }}>Fix a mistake</Button>
            {!draft ? <p className="mt-1 text-ui-sm text-ink">This week is paid and stays as it is. A fix goes on next week&apos;s check.</p> : null}
          </div>

          {week.earlier.length > 0 ? (
            <section aria-labelledby="earlier-h">
              <h2 id="earlier-h" className="mb-2 text-ui-base font-semibold text-ink">Earlier weeks</h2>
              <ul className="flex flex-wrap gap-2">
                {week.earlier.map((e) => (
                  <li key={e.id}><Link href={`/admin/payroll?period=${e.id}`} className="inline-flex min-h-tap items-center rounded-ui border border-surface-line bg-surface px-3 text-ui-sm text-ink">{formatDateWeekday(e.weekEnding)} · {e.status === 'open' ? 'open' : e.status}</Link></li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </div>

      {draft ? (
        <BottomBar nav inlineAt="never" className="shadow-card">
          <div className="mx-auto flex w-full max-w-7xl flex-col gap-1 md:flex-row-reverse md:items-center md:justify-between md:gap-6 md:px-2">
            <div className="md:w-96 md:shrink-0">
              {week.viewer?.canApprove ? (
                <Button size="md" className="min-h-[3.25rem] w-full text-ui-lg" disabled={!week.canApprove} onClick={() => setConfirming(true)}>Approve {formatMoney(week.totals.amount)}</Button>
              ) : (
                <p className="flex min-h-[3.25rem] w-full items-center justify-center rounded-ui border border-surface-line bg-surface-subtle px-3 text-center text-ui-lg font-semibold text-ink">{formatMoney(week.totals.amount)} · an owner approves</p>
              )}
            </div>
            <div className="min-w-0 text-center md:text-left">
              {offWhy ? <p className="text-ui-base font-semibold text-ink" role="status">{offWhy}</p> : null}
              <p className="text-ui-sm text-ink">{openNeeds.length ? `${openNeeds.length} ${openNeeds.length === 1 ? 'thing needs' : 'things need'} you. ` : ''}{week.totals.people} {week.totals.people === 1 ? 'person' : 'people'} · payday {formatDateWeekday(week.period.payDate)}</p>
            </div>
          </div>
        </BottomBar>
      ) : null}

      <Dialog open={confirming} onOpenChange={(o) => { if (!busy) setConfirming(o) }}>
        <DialogContent title={`Approve ${formatMoney(week.totals.amount)}?`} description={`This pays ${week.totals.people} ${week.totals.people === 1 ? 'person' : 'people'} on ${formatDateWeekday(week.period.payDate)}. An approved week never reopens: a mistake is fixed on next week's check.`}>
          {week.backlog.jobs > 0 ? (
            <p className="rounded-ui border border-amber-400 bg-amber-50 p-3 text-ui-base text-ink"><b>Includes {formatMoney(week.backlog.amount)} for {week.backlog.jobs} job{week.backlog.jobs > 1 ? 's' : ''} that finished before {formatDateWeekday(week.backlog.since)}.</b> Nothing has paid {week.backlog.jobs > 1 ? 'them' : 'it'} yet. Make sure that is right.</p>
          ) : null}
          {missingHours.length ? (
            <p className="rounded-ui border border-danger bg-red-50 p-3 text-ui-base text-ink"><b>No hours entered for {missingHours.map((n) => n.name).join(', ')}.</b> They are paid nothing for hours this week. Hours added later go on next week&apos;s check as a fix.</p>
          ) : null}
          {noRateWarnings.length ? (
            <div className="rounded-ui border border-amber-400 bg-amber-50 p-3 text-ui-base text-ink">
              <ul className="space-y-1">{noRateWarnings.map((w, i) => <li key={i}>{formatDatesInText(w.text)}</li>)}</ul>
              <Link href="/admin/comp-plans" className="font-semibold text-brand-700 underline">Set the pay rate</Link>
            </div>
          ) : null}
          {clockLookWarnings.length ? (
            <div className="rounded-ui border border-amber-400 bg-amber-50 p-3 text-ui-base text-ink">
              <ul className="space-y-1">{clockLookWarnings.map((w, i) => <li key={i}>{formatDatesInText(w.text)}</li>)}</ul>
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

      <PaidAsDialog person={paidAsPerson} onClose={() => setPaidAsPerson(null)} onSaved={load} />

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

/** Why the list is longer than the People box: "6 to pay, 1 missing hours". */
function peopleCounted(people: PayWeekPerson[], paid: number, draft: boolean) {
  const rest = people.filter((p) => p.total <= 0)
  const missing = rest.filter((p) => p.hoursMissing).length
  return [`${paid} ${draft ? 'to pay' : 'paid'}`, missing ? `${missing} missing hours` : '', rest.length - missing ? `${rest.length - missing} at $0` : ''].filter(Boolean).join(', ')
}

/** Open week only: the server's "still owed" includes this check's take-back, so this is what remains after it. */
function owedAfter(advances: PayWeekData['advances'], userId: string) {
  return advances.filter((a) => a.userId === userId).reduce((s, a) => s + Math.round((a.outstanding - a.thisWeek) * 100), 0) / 100
}

/** The first part of the pay week ("Monday to Sunday"); the closing and paying rules open under it. */
function PayWeekWords({ words }: { words: string }) {
  const [days, ...rest] = words.split(' · ')
  return (
    <div className="min-w-0 py-1 text-ui-sm text-ink">
      <p>Pay week: {days.replace('–', ' to ')}</p>
      {rest.length ? (
        <details>
          <summary className="flex min-h-tap cursor-pointer list-none items-center font-semibold text-brand-700 underline underline-offset-2 [&::-webkit-details-marker]:hidden">More about the pay week</summary>
          <p>{rest.join(' · ')}</p>
        </details>
      ) : null}
    </div>
  )
}

/** Waiting codes only the office can clear (waitingReason, lib/payroll-period-materialization.ts). Money still owed or being billed is just waiting. */
const NEEDS_A_FIX = new Set(['no_sale_amount', 'missing_commission_base', 'missing_costs', 'missing_eligibility_timestamp', 'missing_participants', 'no_resolvable_participant_plans', 'no_pay_plan_on_sale_date'])

/** Jobs not paid this week, folded by why. The reason itself is the group; "owes" reasons carry each job's own figures on its row. */
function Waiting({ waiting, onChange }: { waiting: PayWeekData['waiting']; onChange: (jobId: string) => void }) {
  const groups = new Map<string, PayWeekData['waiting']>()
  for (const w of waiting) {
    const why = w.code === 'owes' ? 'Customer still owes' : w.reason
    groups.set(why, [...(groups.get(why) ?? []), w])
  }
  return (
    <section aria-labelledby="wait-h">
      <h2 id="wait-h" className="mb-2 text-ui-base font-semibold text-ink">Waiting, not on this check</h2>
      <Card className="divide-y divide-surface-line overflow-hidden">
        {Array.from(groups, ([why, jobs]) => (
          <details key={why} className="group">
            <summary className="flex min-h-tap cursor-pointer list-none items-center gap-2 px-4 py-2 [&::-webkit-details-marker]:hidden">
              <span aria-hidden className="text-ink transition-transform group-open:rotate-90">›</span>
              <span className="min-w-0 flex-1 text-ui-base text-ink">{why}{jobs.some((j) => NEEDS_A_FIX.has(j.code)) ? <Badge tone="warning" className="ml-2 before:hidden">Needs a fix</Badge> : null}</span>
              <Badge tone="neutral" className="shrink-0 before:hidden">{jobs.length} job{jobs.length === 1 ? '' : 's'}</Badge>
            </summary>
            <ul className="divide-y divide-surface-line border-t border-surface-line">
              {jobs.map((w) => (
                <li key={w.jobId} className="px-4 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-x-3">
                    <Link href={`/ops/jobs/${w.jobId}`} className="inline-flex min-h-tap items-center font-semibold text-ink underline underline-offset-2">Job {w.jobNumber}</Link>
                    <button type="button" onClick={() => onChange(w.jobId)} className="min-h-tap text-ui-sm font-semibold text-brand-700 underline underline-offset-2">Change who gets what</button>
                  </div>
                  <p className="break-words text-ui-sm text-ink">{w.address}</p>
                  {w.reason !== why ? <p className="text-ui-sm font-medium text-ink">{w.reason}</p> : null}
                  {w.who.length ? <p className="text-ui-sm text-ink-muted">{w.who.map((x) => `${x.name} ${formatMoney(x.estimate)}`).join(' · ')}</p> : null}
                </li>
              ))}
            </ul>
          </details>
        ))}
      </Card>
    </section>
  )
}

function Person({ p, paidAs, onPaidAs, draft, leftAfter, open, toggle, onChange, onRemove }: { p: PayWeekPerson; /** null = not set; undefined = not switched on. */ paidAs?: PaidAs | null; onPaidAs: () => void; draft: boolean; leftAfter: number; open: boolean; toggle: () => void; onChange?: (p: PayWeekPerson, l: PayWeekLine) => void; onRemove?: (id: string) => void }) {
  const advanceBack = -p.lines.reduce((s, l) => s + (l.adjustmentKind === 'advance_recovery' ? l.amount : 0), 0)
  return (
    <div className="border-b border-surface-line last:border-b-0">
      <button type="button" onClick={toggle} aria-expanded={open} className="flex min-h-[3.5rem] w-full items-center gap-3 px-4 py-2 text-left hover:bg-inset">
        <span aria-hidden className={cn('text-ink transition-transform', open && 'rotate-90')}>›</span>
        <span className="min-w-0 flex-1 sm:flex sm:items-baseline sm:gap-3">
          <span className="block break-words font-semibold text-ink sm:min-w-[12rem]">{p.name}<PaidAsTag paidAs={paidAs} className="ml-2" /></span>
          <span className="block text-ui-sm text-ink-muted">{p.roleLabel}</span>
          {advanceBack > 0 ? <span className="block text-ui-sm font-semibold text-ink">{draft ? `Advance taken out of this check: ${formatPrice(advanceBack)}${leftAfter > 0 ? ` · ${formatPrice(leftAfter)} still owed after this` : ''}` : `${formatPrice(advanceBack)} advance repaid`}</span> : null}
        </span>
        <span className="shrink-0 text-right text-ui-lg font-bold tabular-nums text-ink">{p.hoursMissing ? <><Badge tone="warning" className="mr-2">Hours missing</Badge>{p.total > 0 ? formatMoney(p.total) : null}</> : formatMoney(p.total)}</span>
      </button>
      {open ? (
        <ul className="bg-inset px-4 py-1 sm:pl-11">
          {paidAs !== undefined ? (
            <li className="flex flex-wrap items-center justify-between gap-x-3 text-ui-base text-ink">
              <span>Paid as: {paidAs ? PAID_AS_LABEL[paidAs] : NOT_SET}</span>
              <button type="button" onClick={onPaidAs} className="min-h-tap min-w-tap text-ui-sm font-semibold text-brand-700 underline underline-offset-2">{paidAs ? 'Change' : 'Set it'}</button>
              {paidAs === '1099' && (p.hoursMissing || p.lines.some((l) => l.kind === 'Hourly')) ? <span className="basis-full pb-2 text-ui-sm">{HOURLY_1099_NOTE}</span> : null}
            </li>
          ) : null}
          {p.lines.length === 0 ? <li className="py-2 text-ui-base text-ink">Nothing this week yet.</li> : null}
          {p.lines.map((l, i) => (
            <li key={i} className="flex items-start justify-between gap-3 border-t border-surface-line py-2 first:border-t-0">
              <span className="min-w-0 break-words">
                <Badge tone="neutral" className="mr-1.5">{l.kind === 'Adjustment' ? (l.adjustmentKind === 'advance_recovery' ? 'Advance' : l.jobId ? adjustmentPayTypeLabel({ kind: l.adjustmentKind ?? 'fix', jobId: l.jobId, amount: l.amount }, {}) : 'Fix') : l.kind}</Badge>
                <span className="break-words text-ui-base text-ink">{(l.jobId ? jobLineLabel(l) : '') || (draft && l.adjustmentKind === 'advance_recovery' ? 'Advance taken out of this check' : formatDatesInText(l.what))}</span>
                <span className="block text-ui-sm text-ink-muted">{formatDatesInText(draft && l.adjustmentKind === 'advance_recovery' ? l.math.replace(/^Advance repaid: /, '') : l.math)}</span>
              </span>
              <span className="shrink-0 text-right">
                <span className={cn('block tabular-nums text-ui-base font-semibold text-ink', l.amount < 0 && 'text-danger')}>{formatMoney(l.amount)}</span>
                {onRemove && l.kind === 'Adjustment' && l.adjustmentId ? <button type="button" onClick={() => onRemove(l.adjustmentId!)} className="min-h-tap text-ui-sm font-semibold text-brand-700 underline underline-offset-2">Remove</button> : null}
                {onChange && l.kind === 'Commission' && l.jobId && l.participantRole ? <button type="button" onClick={() => onChange(p, l)} className="min-h-tap min-w-tap text-ui-sm font-semibold text-brand-700 underline underline-offset-2">Change</button> : null}
              </span>
            </li>
          ))}
          {p.raw < 0 ? <li className="py-2 text-ui-sm text-ink">The check can&apos;t go below $0. {formatMoney(-p.raw)} is carried to next week as a balance when you approve.</li> : null}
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
        <p className="text-ui-base text-ink-muted">{formatDatesInText(n.what)}{n.fromWeek ? ` (earned the week ending ${formatDateWeekday(n.fromWeek)}; it can't be paid there, so it goes on this check)` : ''}</p>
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
          <Button onClick={() => onMinimum(n.userId, true)}>Yes, pay {formatMoney(n.minimum)}</Button>
          <Button variant="secondary" onClick={() => onMinimum(n.userId, false)}>No, commission only</Button>
        </div>
      </div>
    )
  }
  if (n.kind === 'plans') {
    return (
      <div>
        <p className="font-semibold text-ink">{n.text}</p>
        <p className="text-ui-base text-ink-muted">{n.names.join(', ')}</p>
        <Button asChild variant="secondary" size="sm" className="mt-2"><Link href={n.href}>Choose a plan</Link></Button>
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
