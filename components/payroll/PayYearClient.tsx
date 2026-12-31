'use client'

import Link from 'next/link'
import * as React from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { Select } from '@/components/ui/field'
import { PageHeader } from '@/components/ui/page-header'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/cn'
import { formatDate, formatMoney } from '@/lib/format'
import { newYearWords, NOT_SET, PAID_AS_LABEL, PAID_AS_SHORT, withLateWeeks, type PaidAs } from '@/lib/paid-as'
import type { LateWeek, PayYear, PayYearRow } from '@/lib/pay-year'

import { PaidAsDialog } from './PaidAsEditor'

const API = '/api/admin/payroll/pay-year'
type Kind = PaidAs | 'none'
const kindOf = (p: PaidAs | null): Kind => p ?? 'none'

/** What each person was paid in a year, by pay date: contractors first (the 1099 list for the accountant). Every number is the server's. */
export default function PayYearClient() {
  const [year, setYear] = React.useState<number | null>(null)
  const [data, setData] = React.useState<(PayYear & { thisYear: number }) | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [kind, setKind] = React.useState<Kind | null>(null)
  const [editing, setEditing] = React.useState<{ id: string; name: string } | null>(null)
  const asked = React.useRef(0)
  /** The weeks past payday of one year: looked at in their own request, after the totals show. null = could not be worked out. */
  const [late, setLate] = React.useState<{ year: number; weeks: LateWeek[] | null } | null>(null)
  const lateYear = React.useRef<number | null>(null)

  const checkWeeks = React.useCallback(async (y: number) => {
    lateYear.current = y
    setLate(null)
    let weeks: LateWeek[] | null = null
    try {
      const r = await fetch(`${API}?year=${y}&part=weeks`, { cache: 'no-store' })
      const b = await r.json()
      if (r.ok && Array.isArray(b?.weeks)) weeks = b.weeks
    } catch { /* shown as not worked out */ }
    if (lateYear.current === y) setLate({ year: y, weeks })
  }, [])

  const load = React.useCallback(async () => {
    const n = ++asked.current
    setError(null)
    try {
      const r = await fetch(`${API}${year ? `?year=${year}` : ''}`, { cache: 'no-store' })
      const b = await r.json().catch(() => null)
      if (n !== asked.current) return
      if (!r.ok) throw new Error(b?.error || 'Could not add up the year')
      setData(b)
      if (b.late?.length && lateYear.current !== b.year) void checkWeeks(b.year)
    } catch (e) {
      if (n === asked.current) setError((e as Error).message)
    }
  }, [year, checkWeeks])
  React.useEffect(() => { setData(null); void load() }, [load])

  const head = (
    <PageHeader
      title="Pay by person for the year"
      subtitle="By pay date: a check paid in January counts in the new year."
      actions={data ? (
        <>
          <Select aria-label="Year" value={String(data.year)} onChange={(e) => { setKind(null); setYear(Number(e.target.value)) }} className="w-auto">
            {[data.thisYear + 1, data.thisYear, data.thisYear - 1, data.thisYear - 2].map((y) => <option key={y} value={y}>{y}</option>)}
          </Select>
          <Button asChild size="sm" variant="secondary"><a href={`${API}?year=${data.year}&format=csv`}>Download CSV</a></Button>
        </>
      ) : undefined}
      className="pb-0"
    />
  )
  if (error) return <div className="flex flex-col gap-4">{head}<Card className="border-danger p-4">{error} <Button variant="secondary" size="sm" onClick={() => void load()}>Try again</Button></Card></div>
  if (!data) return <div className="flex flex-col gap-4">{head}<Skeleton className="h-16" /><Skeleton className="h-64" /></div>

  // Contractors first: that is the list the accountant asks for. Otherwise the first type there is.
  const picked: Kind = kind ?? (data.totals.some((t) => t.paidAs === '1099') ? '1099' : kindOf(data.totals[0]?.paidAs ?? null))
  const rows = data.rows.filter((r) => kindOf(r.paidAs) === picked)
  return (
    <div className="flex flex-col gap-4">
      {head}
      {data.totals.length ? (
        <div role="group" aria-label="How people are paid" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {data.totals.map((t) => (
            <button key={kindOf(t.paidAs)} type="button" aria-pressed={picked === kindOf(t.paidAs)} onClick={() => setKind(kindOf(t.paidAs))} className={cn('min-h-tap min-w-0 rounded-ui border px-3 py-2 text-left text-ink', picked === kindOf(t.paidAs) ? 'border-accent bg-accent-soft ring-2 ring-accent' : 'border-surface-line bg-surface')}>
              <span className="block text-ui-sm font-semibold">{t.paidAs ? PAID_AS_SHORT[t.paidAs] : NOT_SET} · {t.people}</span>
              <span className="block text-ui-base font-bold tabular-nums">{formatMoney(t.amount)}</span>
            </button>
          ))}
        </div>
      ) : null}
      {picked === '1099' ? (
        <p className="text-ui-base text-ink">{data.limit === null ? `The 1099 limit for ${data.year} is not in the CRM. Ask your accountant.` : `A contractor paid ${formatMoney(data.limit, { whole: true })} or more in ${data.year} gets a 1099.`}</p>
      ) : null}
      {rows.length === 0 ? <EmptyState title={`Nobody paid in ${data.year}`} body="Approved checks show here by their pay date." /> : (
        <Card className="divide-y divide-surface-line overflow-hidden">
          {rows.map((r) => <PersonRow key={`${r.userId}-${r.paidAs ?? ''}`} r={r} limit={data.limit} onOpen={data.ready ? () => setEditing({ id: r.userId, name: r.name }) : undefined} />)}
        </Card>
      )}
      {data.late.length && late?.year !== data.year ? (
        <Card role="status" className="p-3 text-ui-base text-ink">Checking unapproved weeks…</Card>
      ) : null}
      <NotCounted data={!data.late.length ? data : late?.year === data.year ? withLateWeeks(data, late.weeks) : data} />
      {data.late.length && late?.year === data.year && !late.weeks ? <Button variant="secondary" size="sm" className="self-start" onClick={() => void checkWeeks(data.year)}>Check the weeks again</Button> : null}
      <ul className="flex list-disc flex-col gap-1 pl-5 text-ui-sm text-ink">
        {data.ready ? null : <li>W-2 and 1099 can be set here after one database update that is waiting for the owner to approve.</li>}
        <li>Only approved weeks count. Pay that was never entered in the CRM is not here.</li>
        {data.outsideHidden ? <li>Pay recorded as made outside the CRM is left out. An owner sees it.</li> : null}
        {data.outside?.byDayPaid ? <li>{data.outside.byDayPaid} outside {data.outside.byDayPaid === 1 ? 'payment goes' : 'payments go'} by the day paid, because the job’s finish date is not known.</li> : null}
        <li>An advance counts when it comes back out of a check, not on the day it was given.</li>
        {data.liveUnits.weeks ? <li>Per-unit pay for {data.liveUnits.weeks} older {data.liveUnits.weeks === 1 ? 'week' : 'weeks'} ({formatMoney(data.liveUnits.amount)}) is worked out live, so it can move a little.</li> : null}
        <li>Crews and suppliers you pay by bill are not here.</li>
      </ul>
      <PaidAsDialog person={editing} onClose={() => setEditing(null)} onSaved={load} />
    </div>
  )
}

/** Money and weeks that are in nobody's total, or may belong to the other year. Named one by one, on the page and in the file. */
function NotCounted({ data }: { data: PayYear }) {
  const un = data.outside?.unmatched ?? []
  const box = 'rounded-ui border border-amber-400 bg-amber-50 p-3 text-ui-base text-ink'
  return (
    <>
      {un.length ? (
        <section className={box} aria-label="Not split by person">
          <p className="font-semibold">{formatMoney(data.outside!.unmatchedAmount)} in {un.length} {un.length === 1 ? 'payment' : 'payments'} isn’t split by person yet.</p>
          <p className="text-ui-sm">It is in nobody’s total, so somebody’s 1099 may be short.</p>
          <ul className="mt-1 divide-y divide-amber-200">
            {un.map((u) => (
              <li key={u.id} className="flex items-start justify-between gap-3 py-1 text-ui-sm">
                <span className="min-w-0 break-words">{u.jobId ? <Link href={`/ops/jobs/${u.jobId}?tab=money`} className="flex min-h-tap items-center font-semibold underline underline-offset-2">Job {u.jobNumber ?? 'with no number'}</Link> : null}<span className="block">{formatDate(u.paidOn)} · {u.payee || 'No name typed'}</span></span>
                <span className="flex min-h-tap shrink-0 items-center font-semibold tabular-nums">{formatMoney(u.amount)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {data.notApproved.length ? (
        <section className={box} aria-label="Never approved">
          <p className="font-semibold">{data.notApproved.length} {data.notApproved.length === 1 ? 'week is' : 'weeks are'} past payday and not approved, so not counted.</p>
          <ul className="mt-1 list-disc pl-5 text-ui-sm">{data.notApproved.map((w) => <li key={`${w.payDate}-${w.weekEnding}`}>Week ending {formatDate(w.weekEnding)}, payday {formatDate(w.payDate)}{w.known ? '' : '. Could not work out if anything is owed'}</li>)}</ul>
        </section>
      ) : null}
      {data.newYear.length ? (
        <section className={box} aria-label="Around New Year">
          <p className="font-semibold">Paydays of Jan 1 to 5</p>
          <ul className="mt-1 flex flex-col gap-1 text-ui-sm">
            {data.newYear.map((w, i) => (
              <li key={i}><b>{formatDate(w.payDate)}</b>{w.approved ? '' : ' (not approved yet)'}{w.checks.length ? `: ${w.checks.map((c) => `${c.name} ${formatMoney(c.amount)}`).join(', ')}` : ''}. {newYearWords(w, data.year)}</li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  )
}

function PersonRow({ r, limit, onOpen }: { r: PayYearRow; limit: number | null; /** Absent = nothing can be set yet. */ onOpen?: () => void }) {
  const cap = limit === null ? '' : formatMoney(limit, { whole: true })
  const gifts = r.extras.count ? `${r.extras.count} gift ${r.extras.count === 1 ? 'card or prize' : 'cards and prizes'} may count too${r.extras.amount ? `: ${formatMoney(r.extras.amount)}` : ''}${r.extras.noValue && r.extras.amount !== null ? ` (${r.extras.noValue} with no value on file)` : ''}` : null
  return (
    <div className="flex items-start justify-between gap-3 px-4 py-3">
      <div className="min-w-0">
        {onOpen ? <button type="button" onClick={onOpen} className="min-h-tap break-words text-left font-semibold text-ink underline underline-offset-2">{r.name}</button> : <p className="flex min-h-tap items-center break-words font-semibold text-ink">{r.name}</p>}
        <p className="flex flex-wrap items-center gap-1.5">
          {r.limit === 'over' ? <Badge tone="warning">{cap} or more: send a 1099</Badge> : r.limit === 'extras' ? <Badge tone="warning">{cap} or more if gifts count</Badge> : r.limit === 'hidden' ? <Badge tone="warning">1099 limit not known: outside pay is hidden</Badge> : null}
          {r.paidAs === '1099' ? <Badge tone={r.w9.onFile ? 'success' : 'warning'}>{r.w9.onFile ? 'W-9 on file' : 'No W-9'}</Badge> : null}
          {r.paidAs === null && onOpen ? <span className="text-ui-sm text-ink">Tap the name to set W-2 or 1099.</span> : r.paidAs && r.paidAs !== '1099' ? <span className="text-ui-sm text-ink">{PAID_AS_LABEL[r.paidAs]}</span> : null}
        </p>
        {r.outside !== 0 ? <p className="mt-1 text-ui-sm text-ink">{formatMoney(r.payroll)} on payroll, {formatMoney(r.outside)} outside it</p> : null}
        {gifts ? <p className="mt-1 text-ui-sm text-ink">{gifts}</p> : null}
      </div>
      <span className="shrink-0 pt-2 text-ui-lg font-bold tabular-nums text-ink">{formatMoney(r.paid)}</span>
    </div>
  )
}
