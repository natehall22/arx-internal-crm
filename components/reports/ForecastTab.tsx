'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'

import { ReportColumns } from '@/components/reports/ReportColumns'
import { compact, shortPeriod } from '@/components/reports/format'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field, Input } from '@/components/ui/field'
import { Segmented } from '@/components/ui/segmented'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { useOrgBrandNames } from '@/hooks/useOrgFeatures'
import { seriesColor } from '@/lib/color-code'
import { formatDateShort } from '@/lib/format'
import { levers, workBack, workForward, type LeverKey, type Rates } from '@/lib/forecast-plan'
import { QUIET_ALL_KEY, QUIET_DAYS, forecastRowHref, forecastRowLabel, type ForecastPeriod } from '@/lib/forecast-row-keys'
import {
  MOVE_WORD, STAGE_LABEL, NOT_IN_SOLD_LINE, emptySplitLine, notInSoldRows, partHint, STEP_LABEL, about, dealWorth, forecastSheet, goalSource, headline, leverLine, changedLine, leverVerdict, testedLine, pct, rangeText, shownFinish, plural, reach, reachLine, shapeStart, signDaysText,
  stageLine, stepBasis, trendLine, usd, whyNoGuess, widenedLine, type DealRow, type ForecastData,
} from '@/lib/forecast-words'
import type { LearnedStepKey } from '@/lib/goals-forecast'
import type { ExportSheet } from '@/lib/xlsx-export'

/** A body is data only when the parts the screen reads are really there (an error body is truthy but is not a forecast). */
function isForecastData(d: unknown): d is ForecastData {
  const x = d as Partial<ForecastData> | null
  return !!x && !!x.periods?.month && !!x.next && Array.isArray(x.months) && Array.isArray(x.steps) && Array.isArray(x.deals?.live) && Array.isArray(x.deals?.quiet)
}

const num = (text: string): number | null => {
  const n = Number(text.replace(/[$,%\s]/g, ''))
  return text.trim() !== '' && Number.isFinite(n) && n > 0 ? n : null
}

/** A typed percent as a share, kept between 0% and 100%; blank or not a number = not known. */
const share = (text: string): number | null => {
  const n = Number(text.replace(/[%\s]/g, ''))
  return text.trim() === '' || !Number.isFinite(n) ? null : Math.min(100, Math.max(0, n)) / 100
}

/** What someone typed over a number of ours. Nothing here is saved. */
type Typed = Partial<Record<LeverKey, string>>

export function ForecastTab({ period, onSheet }: { period: ForecastPeriod; /** What the Export menu writes: the figures on screen. */ onSheet: (sheet: ExportSheet | null) => void }) {
  const company = useOrgBrandNames().name
  const [data, setData] = useState<ForecastData | null>(null)
  const [failed, setFailed] = useState(false)
  const [planFor, setPlanFor] = useState<'period' | 'next' | null>(null)
  const [goals, setGoals] = useState<Record<string, string>>({})
  const [typed, setTyped] = useState<Typed>({})
  const [saving, setSaving] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let live = true
    fetch('/api/reports/forecast', { cache: 'no-store' })
      .then(async (r) => (r.ok ? await r.json() : null))
      .catch(() => null)
      .then((d) => { if (live) isForecastData(d) ? setData(d) : setFailed(true) })
    return () => { live = false }
  }, [])
  useEffect(() => { setPlanFor(null); setNote(null) }, [period])

  const view = data?.periods[period] ?? null
  const nextKey = data?.next.month ?? ''
  const thisMonth = data?.today.slice(0, 7) ?? ''
  const typedGoal = (key: string, saved: number | null) => (goals[key] === undefined ? saved : num(goals[key]))
  const goal = view ? typedGoal(period, view.goal?.dollars ?? null) : null
  const nextGoal = data ? typedGoal('next', data.next.goal?.dollars ?? null) : null

  const plan = useMemo(() => {
    if (!data || !view) return null
    const rates: Rates = {}
    for (const s of data.steps) rates[s.key] = typed[s.key] === undefined ? s.rate : share(typed[s.key]!)
    const averageSale = typed.averageSale === undefined ? data.averageSale.value : num(typed.averageSale)
    const state = goal === null ? null : reach(view, goal)
    // A few working days, or a gap that size of stretch has hardly ever closed: the useful plan is next month's.
    const late = view.workdays < 5 || state === 'out_of_reach' || state === 'long_shot'
    const which = planFor ?? (late || state === 'met' ? 'next' : 'period')
    const target = which === 'next'
      ? { key: 'next', label: data.next.label, goal: nextGoal, soFar: 0, workdays: data.next.workdays, month: data.next.month }
      : { key: period, label: view.label, goal, soFar: view.soFar, workdays: view.workdays, month: period === 'month' ? thisMonth : null }
    const dollars = target.goal === null ? null : Math.max(0, target.goal - target.soFar)
    const stages = dollars === null ? null : workBack({ shape: data.shape, dollars, averageSale, rates, workdays: target.workdays })
    const list = levers({
      shape: data.shape, averageSale: { now: data.averageSale.value, best: data.averageSale.best },
      rates: Object.fromEntries(data.steps.map((s) => [s.key, s.rate])), best: Object.fromEntries(data.steps.map((s) => [s.key, s.best])), pace: data.pace,
    })
    // The top change on its own, along the same line as the plan: doors (or quotes) through the rates.
    const first = shapeStart(data.shape)
    const top = list[0]
    const withTop = !top ? null : workForward({
      shape: data.shape, workdays: data.next.workdays, perDay: top.key === first ? top.to : data.pace[first]?.now ?? 0, averageSale: top.key === 'averageSale' ? top.to : data.averageSale.value,
      rates: Object.fromEntries(data.steps.map((s) => [s.key, s.key === top.key ? top.to : s.rate])),
    })
    return { which, target, dollars, stages, rates, averageSale, list, withTop }
  }, [data, view, goal, nextGoal, typed, planFor, period, thisMonth])

  useEffect(() => {
    onSheet(data && view ? forecastSheet(data, view, goal, plan?.stages && plan.target.goal ? { title: `To reach ${usd(plan.target.goal)} in ${plan.target.label}`, stages: plan.stages } : null, company, period) : null)
    return () => onSheet(null)
  }, [data, view, goal, plan, company, onSheet, period])

  async function saveGoal() {
    if (!plan?.target.month || !plan.target.goal) return
    const { month, key, goal: dollars, label } = plan.target
    setSaving(true)
    setNote(null)
    const res = await fetch('/api/reports/forecast', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ month, goal: dollars }) }).catch(() => null)
    const body = res ? await res.json().catch(() => ({})) : {}
    setSaving(false)
    if (!res?.ok) return setNote({ ok: false, text: body?.error || 'The goal was not saved. Try again.' })
    setNote({ ok: true, text: `Saved: ${usd(dollars!)} for ${label}.` })
    // Only the goals changed, so only they come back.
    const g = body?.goals as Record<ForecastPeriod | 'next', ForecastData['next']['goal']> | undefined
    if (g) setData((d) => d && { ...d, periods: { month: { ...d.periods.month, goal: g.month }, quarter: { ...d.periods.quarter, goal: g.quarter }, year: { ...d.periods.year, goal: g.year } }, next: { ...d.next, goal: g.next } })
    setGoals((g) => { const { [key]: _saved, ...rest } = g; return rest })
  }

  if (failed) return <Card className="p-4"><p role="alert" className="m-0 text-ui-base text-ink">Couldn&apos;t load the forecast. Refresh the page to try again.</p></Card>
  if (!data || !view || !plan) return <Card className="p-4"><p role="status" className="m-0 text-ui-base text-ink">Working out the forecast…</p></Card>

  const quietCount = data.deals.quiet.reduce((n, r) => n + r.count, 0)
  return (
    <div className="flex flex-col gap-3 text-ink">
      <Headed view={view} goal={goal} period={period} data={data} />
      <Split data={data} period={period} />
      <Basis data={data} goal={typedGoal('month', data.periods.month.goal?.dollars ?? null)} />
      <Card className="p-4">
        <h2 className="m-0 text-ui-section font-semibold">What would it take?</h2>
        {goal !== null ? <p className="m-0 mt-1 text-ui-base">{reachLine(view, goal, data.averageSale.value, data.signDays.now)}</p> : null}
        <div className="mt-3">
          <Segmented label="Plan for" value={plan.which} onChange={(v) => { setPlanFor(v); setNote(null) }} className="w-full sm:w-auto" items={[{ value: 'period', label: `Rest of ${period === 'month' ? view.label.split(' ')[0] : view.label}` }, { value: 'next', label: data.next.label }]} />
        </div>
        {plan.which === 'next' && data.next.likely !== null ? <p className="m-0 mt-2 text-ui-base">At the pace of the last 90 days, {data.next.label.split(' ')[0]} would bring about {about(data.next.likely)}{data.shape === 'field' ? ', change orders and other leads included' : ''}. A busier or slower season will move that.</p> : null}
        <div className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <div>
            <div className="grid grid-cols-2 gap-3">
              <Field label={`Goal for ${plan.target.label}`} className="col-span-2">
                {(p) => <Input {...p} inputMode="decimal" value={goals[plan.target.key] ?? (plan.target.goal === null ? '' : usd(plan.target.goal))} placeholder="Type a goal" onChange={(e) => { setGoals((g) => ({ ...g, [plan.target.key]: e.target.value })); setNote(null) }} />}
              </Field>
              {data.steps.map((s) => (
                <Field key={s.key} label={STEP_LABEL[s.key]}>
                  {(p) => <Input {...p} inputMode="decimal" value={typed[s.key] ?? (s.rate === null ? '' : pct(s.rate))} placeholder="%" onChange={(e) => setTyped((t) => ({ ...t, [s.key]: e.target.value }))} />}
                </Field>
              ))}
              <Field label="Average sale">
                {(p) => <Input {...p} inputMode="decimal" value={typed.averageSale ?? (data.averageSale.value === null ? '' : usd(data.averageSale.value))} placeholder="$" onChange={(e) => setTyped((t) => ({ ...t, averageSale: e.target.value }))} />}
              </Field>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {data.canSaveGoal && plan.target.month ? <Button type="button" onClick={saveGoal} loading={saving} disabled={!plan.target.goal || goals[plan.target.key] === undefined}>Save goal</Button> : null}
              {Object.keys(typed).length > 0 || Object.keys(goals).length > 0 ? <Button type="button" variant="secondary" onClick={() => { setTyped({}); setGoals({}); setNote(null) }}>Back to our numbers</Button> : null}
            </div>
            {note ? <p role={note.ok ? 'status' : 'alert'} className="m-0 mt-2 text-ui-base font-semibold">{note.text}</p> : null}
            <p className="m-0 mt-2 text-ui-sm">{plan.target.month ? 'Change any number to try it. Only Save goal saves anything.' : 'Change any number to try it. Goals are saved month by month, so this one is only for trying.'}</p>
          </div>
          <Needed data={data} plan={plan} tryDoors={typed[data.shape === 'field' ? 'doors' : 'quotes']} onTry={(v) => setTyped((t) => ({ ...t, [data.shape === 'field' ? 'doors' : 'quotes']: v }))} />
        </div>
        {plan.list.length > 0 ? (
          <div className="mt-4 border-t border-surface-line pt-3">
            <h3 className="m-0 text-ui-base font-semibold">Biggest lever</h3>
            <p className="m-0 mt-1 text-ui-base">{leverLine(plan.list[0])}{leverVerdict(plan.list[0], plan.withTop, nextGoal)}</p>
            {plan.list.length > 1 ? <Fold label="Other changes that would help"><ul className="m-0 mt-2 flex list-disc flex-col gap-1 pl-5 text-ui-base">{plan.list.slice(1, 4).map((l) => <li key={l.key}>{leverLine(l)}</li>)}</ul></Fold> : null}
          </div>
        ) : null}
      </Card>
      <Card className="p-4">
        <h2 className="m-0 text-ui-section font-semibold">What can we do today?</h2>
        {data.deals.live.length === 0 ? <p className="m-0 mt-1 text-ui-base">No open deal has been worked in the last {QUIET_DAYS} days.</p> : (
          <>
            <p className="m-0 mt-1 text-ui-base">Open deals worked in the last {QUIET_DAYS} days. What they are worth is a guide for where to spend the day. It is not added to the likely finish.</p>
            <ul className="m-0 mt-2 list-none p-0">{data.deals.live.map((r) => <Deals key={r.key} row={r} />)}</ul>
          </>
        )}
        {quietCount > 0 ? (
          <div className="mt-3 rounded-ui border border-surface-line bg-inset p-3">
            <p className="m-0 text-ui-base"><strong>Gone quiet: {plural(quietCount, 'deal')}.</strong> Nothing has happened on them in {QUIET_DAYS} days, so they are not counted anywhere above. Work them or mark them lost.</p>
            <ul className="m-0 mt-1 list-none p-0">{data.deals.quiet.map((r) => <Deals key={r.key} row={r} />)}</ul>
            <Link href={forecastRowHref(QUIET_ALL_KEY)} className="mt-1 inline-flex min-h-[44px] items-center font-semibold text-ink underline">Work all {quietCount.toLocaleString('en-US')}</Link>
          </div>
        ) : null}
        {data.deals.saidNo ? <ul className="m-0 mt-2 list-none p-0"><Deals row={data.deals.saidNo} /></ul> : null}
      </Card>
    </div>
  )
}

/** 1. Where the period is headed. */
function Headed({ view, goal, period, data }: { view: ForecastData['periods']['month']; goal: number | null; period: ForecastPeriod; data: ForecastData }) {
  const guess = view.likely !== null && view.low !== null && view.high !== null
  const finish = shownFinish(view)
  const gap = goal === null ? null : goal - (finish ?? view.soFar)
  const typedGoal = goal !== (view.goal?.dollars ?? null)
  const tiles: StatTile[] = [
    { label: 'Sold so far', money: true, value: usd(view.soFar), href: '/reports/explore?template=sales-by-month&period=ytd' },
    { label: 'Likely finish', money: true, value: finish === null ? null : usd(finish), hint: guess && view.low !== view.high ? rangeText({ low: view.low!, high: view.high!, soFar: view.soFar }) : undefined, keepHint: true },
    { label: 'Goal', money: true, value: goal === null ? null : usd(goal), hint: typedGoal ? 'Trying this number' : goalSource(view.goal, period), keepHint: true },
    { label: gap !== null && gap < 0 ? 'Over by' : guess ? 'Short by' : 'To go', money: true, value: gap === null ? null : usd(Math.abs(gap)), hint: view.daysLeft === 0 ? 'Today is the last day' : `${plural(view.daysLeft, 'day')} left`, keepHint: true },
  ]
  const top = Math.max(goal ?? 0, view.high ?? 0, view.soFar, 1) * 1.04
  const at = (v: number) => `${Math.max(0, Math.min(100, (v / top) * 100))}%`
  const no = whyNoGuess(view)
  const months = view.goal?.from === 'saved' && period !== 'month' && data.periods.month.goal ? data.periods.month.goal.dollars * (period === 'quarter' ? 3 : 12) : null
  return (
    <Card className="p-4">
      <h2 className="m-0 text-ui-base font-semibold">{view.label}</h2>
      <p className="m-0 mt-1 text-xl font-semibold leading-snug sm:text-2xl" data-testid="forecast-headline">{headline(view, goal)}</p>
      {goal !== null || guess ? <>
      <div className="relative mt-4 h-5" role="img" aria-label={[`Sold ${usd(view.soFar)}`, guess && view.low !== view.high ? `likely range ${rangeText({ low: view.low!, high: view.high!, soFar: view.soFar })}` : '', goal === null ? '' : `goal ${usd(goal)}`].filter(Boolean).join(', ')}>
        <span className="absolute inset-x-0 inset-y-1 rounded bg-surface-line" />
        {guess ? <span className="absolute inset-y-1 rounded opacity-40" style={{ left: at(view.low!), width: `calc(${at(view.high!)} - ${at(view.low!)})`, background: seriesColor(0) }} /> : null}
        <span className="absolute inset-y-1 left-0 rounded" style={{ width: at(view.soFar), background: seriesColor(0) }} />
        {goal !== null ? <span className="absolute inset-y-0 w-0.5 bg-current" style={{ left: at(goal) }} /> : null}
      </div>
      <p aria-hidden="true" className="m-0 mt-1 flex flex-wrap gap-x-4 text-ui-sm">
        <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-[3px]" style={{ background: seriesColor(0) }} />Sold</span>
        {guess && view.low !== view.high ? <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-[3px] opacity-40" style={{ background: seriesColor(0) }} />Likely range</span> : null}
        {goal !== null ? <span className="flex items-center gap-1.5"><span className="h-3.5 w-0.5 bg-current" />Goal</span> : null}
      </p>
      </> : null}
      <StatTiles tiles={tiles} className="mt-3" />
      {period === 'month' && guess && view.daysLeft > 0 && data.lookBack ? <p className="m-0 mt-3 text-ui-base">{testedLine(data.lookBack)}</p> : null}
      {period !== 'month' && view.rule === 'pace' ? <p className="m-0 mt-3 text-ui-base">This carries the last {view.paceDays} days forward. It has not been tested on past {period}s, and a busier or slower season will move it.</p> : null}
      {widenedLine(view) ? <p className="m-0 mt-3 text-ui-base">{widenedLine(view)}</p> : null}
      {no ? <p className="m-0 mt-3 text-ui-base">{no}</p> : null}
      {months !== null && Math.abs(months - view.goal!.dollars) > 1 ? <p className="m-0 mt-3 text-ui-base">Your saved {period} goal is {usd(view.goal!.dollars)}, but {period === 'quarter' ? 'three' : 'twelve'} months at {usd(data.periods.month.goal!.dollars)} is {usd(months)}.</p> : null}
      {guess && view.daysLeft > 0 ? (
        <details className="mt-1">
          <summary className="flex min-h-[44px] cursor-pointer items-center text-ui-base font-semibold underline">How sure is this?</summary>
          <p className="m-0 text-ui-base">The likely finish is what is already sold plus {view.rule === 'middle' ? 'what a middle stretch of this many days brought before' : `the pace of the last ${view.paceDays} days (${usd(view.pacePerDay * 30)} every 30 days). It does not know the season`}. {view.widened ? '' : 'The range is where 8 of 10 past stretches this long landed. '}Signed change orders count as sold.</p>
        </details>
      ) : null}
    </Card>
  )
}

/** Where it comes from: by type, new or existing, builder work and recurring plans. Drawn only when there is something to tell apart. */
function Split({ data, period }: { data: ForecastData; period: ForecastPeriod }) {
  const s = data.split?.periods[period]
  const groups = [s?.types ? { title: 'By type', parts: s.types } : null, s?.accounts ? { title: 'New or existing', parts: s.accounts } : null].filter((g): g is NonNullable<typeof g> => g !== null)
  const empty = data.shape === 'quotes' && !!data.split && !data.months.some((m) => m.sales > 0)
  const noTypes = !!data.split?.noTypes
  const left = notInSoldRows(s?.builder, data.recurring)
  if (!groups.length && !left.length && !empty && !noTypes) return null
  const sold = data.periods[period].soFar
  const guessed = groups.some((g) => g.parts.some((p) => p.likely !== null))
  return (
    <Card className="p-4" data-testid="forecast-split">
      <h2 className="m-0 text-ui-section font-semibold">Where does it come from?</h2>
      {empty ? <p className="m-0 mt-1 text-ui-base">{emptySplitLine(data.split!.typeNames)}</p> : null}
      {groups.length ? (
        <div className={`mt-2 grid grid-cols-1 gap-4 ${groups.length > 1 ? 'lg:grid-cols-2' : ''}`}>
          {groups.map((g) => (
            <div key={g.title}>
              <h3 className="m-0 text-ui-base font-semibold">{g.title}</h3>
              <ul className="m-0 mt-1 list-none p-0">
                {g.parts.map((p) => (
                  <li key={p.key} className="border-b border-surface-line py-2">
                    <div className="flex items-baseline justify-between gap-3 text-ui-base font-semibold"><span className="min-w-0 break-words">{p.label}</span><span className="tabular-nums">{usd(p.amount)}</span></div>
                    <span aria-hidden="true" className="mt-1 block h-2 overflow-hidden rounded-ui bg-surface-line"><span className="block h-2" style={{ width: `${sold > 0 ? Math.max(0, Math.min(100, (p.amount / sold) * 100)) : 0}%`, background: seriesColor(0) }} /></span>
                    <span className="mt-1 block text-ui-sm">{partHint(p)}</span>
                  </li>
                ))}
              </ul>
              <p className="m-0 flex justify-between gap-3 py-2 text-ui-base"><span>Sold so far</span><span className="font-semibold tabular-nums">{usd(sold)}</span></p>
            </div>
          ))}
        </div>
      ) : null}
      {guessed ? <p className="m-0 mt-1 text-ui-sm">Each type is guessed from its own sales, so they may not add up to the likely finish above.</p> : null}
      {noTypes && !empty ? <p className="m-0 mt-2 text-ui-base">None of these customers has a type yet. Set it on the customer to see sales by type.</p> : null}
      {left.length ? (
        <div className="mt-3" data-testid="forecast-not-in-sold">
          <h3 className="m-0 text-ui-base font-semibold">Not in Sold</h3>
          <dl className="m-0 mt-1">
            {left.map((r) => (
              <div key={r.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 border-b border-surface-line py-2 text-ui-base">
                <dt className="min-w-0 break-words">{r.label}</dt>
                <dd className="m-0 whitespace-nowrap text-right font-semibold tabular-nums">{r.value}</dd>
                {r.note ? <dd className="col-span-2 m-0 text-ui-sm">{r.note}</dd> : null}
              </div>
            ))}
          </dl>
          <p className="m-0 mt-2 text-ui-sm">{NOT_IN_SOLD_LINE}</p>
        </div>
      ) : null}
    </Card>
  )
}

/** 2. What it is based on: the months, and the company's own rates against its own past. */
function Basis({ data, goal }: { data: ForecastData; goal: number | null }) {
  const field = data.shape === 'field'
  const trend = trendLine(data.months)
  // From the first month with a sale: the months before it are the system starting, not misses.
  const full = data.months.slice(Math.max(0, data.months.findIndex((m) => m.sold !== 0)), -1)
  const met = goal === null ? null : full.filter((m) => m.sold >= goal).length
  const now = data.averageSale
  type Row = { key: string; label: string; now: string; before: string; move: string; basis: string }
  const rows: Row[] = [
    ...data.steps.map((s): Row => ({ key: s.key, label: STEP_LABEL[s.key], now: s.rate === null ? '–' : pct(s.rate), before: s.before ? pct(s.before.rate) : '–', move: s.move ? MOVE_WORD[s.move] : '–', basis: stepBasis(s) })),
    { key: 'sale', label: 'Average sale', now: now.value === null ? '–' : usd(now.value), before: now.before ? usd(now.before.value) : '–', move: now.move ? MOVE_WORD[now.move] : '–', basis: now.value === null ? (now.sales ? `Only ${plural(now.sales, 'sale')} so far, too few to say` : 'Nothing to go by yet') : `${plural(now.sales, 'sale')}, ${now.days ? `last ${now.days} days` : 'all so far'}` },
    ...(field ? [{ key: 'days', label: 'Inspection to signature, middle sale', now: data.signDays.now ? signDaysText(data.signDays.now.days) : '–', before: data.signDays.before ? signDaysText(data.signDays.before.days) : '–', move: !data.signDays.now || !data.signDays.before || Math.min(data.signDays.now.sample, data.signDays.before.sample) < 10 ? '–' : Math.abs(data.signDays.now.days - data.signDays.before.days) < 3 ? MOVE_WORD.same : data.signDays.now.days > data.signDays.before.days ? 'Slower' : 'Faster', basis: data.signDays.now ? `${plural(data.signDays.now.sample, 'sale')}, last 180 days` : 'Too few sales to say' }] : []),
  ]
  const { gaps } = data
  const changed = changedLine(data)
  return (
    <Card className="p-4">
      <h2 className="m-0 text-ui-section font-semibold">What is it based on?</h2>
      {trend ? <p className="m-0 mt-1 text-ui-base">{trend}{met !== null ? ` ${met} of ${plural(full.length, 'full month')} reached ${usd(goal!)}.` : ''}</p> : null}
      {data.months.length === 0 ? <p className="m-0 mt-1 text-ui-base">Nothing has been sold here yet. The trend starts with the first signed sale.</p> : (
        <div className="mt-3">
          <ReportColumns
            rows={data.months.map((m) => ({ key: m.month, label: `${shortPeriod(m.month, '@month').replace('\n', ' ')} ${m.month === data.today.slice(0, 7) ? 'so far' : ''}`.trim(), values: [m.sold], texts: [`${usd(m.sold)} from ${plural(m.sales, 'sale')}`] }))}
            series={[{ label: 'Sold' }]} axis={(n) => compact(n, true)} short={(k) => shortPeriod(k, '@month')} target={goal === null ? undefined : { value: goal, label: `Goal ${compact(goal, true)}` }}
          />
          <details>
            <summary className="flex min-h-[44px] cursor-pointer items-center text-ui-base font-semibold underline">Show the numbers</summary>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-ui-sm tabular-nums">
                <thead><tr className="border-b border-surface-line text-right">{['Month', 'Sold', 'Sales', ...(field ? ['Doors', 'Set', 'Done'] : ['Quotes'])].map((h, i) => <th key={h} scope="col" className={i === 0 ? 'sticky left-0 bg-surface py-2 pr-3 text-left' : 'px-2 py-2'}>{h}</th>)}</tr></thead>
                <tbody>{data.months.map((m) => (
                  <tr key={m.month} className="border-b border-surface-line text-right">
                    <th scope="row" className="sticky left-0 whitespace-nowrap bg-surface py-2 pr-3 text-left font-semibold">{shortPeriod(m.month, '@month').replace('\n', ' ')}</th>
                    <td className="px-2">{usd(m.sold)}</td><td className="px-2">{m.sales}</td>
                    {field ? <><td className="px-2">{m.doors.toLocaleString('en-US')}</td><td className="px-2">{m.sets}</td><td className="px-2">{m.sits}</td></> : <td className="px-2">{m.quotes}</td>}
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </details>
        </div>
      )}
      {changed ? <p className="m-0 mt-2 text-ui-base" data-testid="forecast-changed">{changed}</p> : null}
      <Fold label="Your rates, now and before">
      <h3 className="m-0 mt-2 hidden text-ui-base font-semibold sm:block">Your rates, now and before</h3>
      <ul className="m-0 mt-1 list-none p-0">
        {rows.map((r) => (
          <li key={r.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 border-b border-surface-line py-2 last:border-0 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,2fr)] sm:items-center">
            <span className="text-ui-base font-semibold">{r.label}</span>
            <span className="text-right text-ui-base font-semibold tabular-nums sm:text-left">{r.now}</span>
            <span className="col-span-2 text-ui-sm sm:col-span-1">{r.move === '–' ? 'Nothing earlier to compare' : `${r.move}${r.before === '–' ? '' : `, was ${r.before}`}`}</span>
            <span className="col-span-2 text-ui-sm sm:col-span-1">{r.basis}</span>
          </li>
        ))}
      </ul>
      {field && gaps.notInYet > 0 ? <p className="m-0 mt-2 text-ui-sm">{plural(gaps.notInYet, 'inspection')} from the last week: result not in yet.</p> : null}
      {field && gaps.noResult > 0 ? <p className="m-0 mt-2 text-ui-sm">{gaps.noResult} of {plural(gaps.booked, 'inspection')} set in the last year (up to a week ago) have no result saved anywhere, so they are left out of &ldquo;{STEP_LABEL.setToSit.toLowerCase()}&rdquo;.{gaps.salesNoSit > 0 ? ` ${gaps.salesNoSit} of ${plural(gaps.sales, 'sale')} had no inspection saved at all.` : ''}</p> : null}
      </Fold>
    </Card>
  )
}

/** Detail that a phone keeps behind one tap; on a computer it is simply there. */
function Fold({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-[44px] items-center border-0 bg-transparent p-0 text-left text-ui-base font-semibold text-ink underline sm:hidden">{open ? `Hide: ${label.toLowerCase()}` : label}</button>
      <div className={open ? '' : 'hidden sm:block'}>{children}</div>
    </div>
  )
}

type Plan = { target: { goal: number | null; label: string; workdays: number }; dollars: number | null; stages: ReturnType<typeof workBack> | null; rates: Rates; averageSale: number | null }

/** 3. From the goal back to the first door or quote, beside what is being done now. */
function Needed({ data, plan, tryDoors, onTry }: { data: ForecastData; plan: Plan; tryDoors: string | undefined; onTry: (v: string) => void }) {
  const first = shapeStart(data.shape)
  const nowPace = data.pace[first]
  const perDay = tryDoors === undefined ? nowPace?.now ?? 0 : num(tryDoors) ?? 0
  const brings = workForward({ shape: data.shape, perDay, averageSale: plan.averageSale, rates: plan.rates, workdays: plan.target.workdays })
  const start = plan.stages?.[plan.stages.length - 1]
  const best = nowPace?.best
  const known = plan.stages?.some((s) => s.total !== null)
  const missing = data.steps.find((s) => plan.rates[s.key as LearnedStepKey] == null)
  const zero = data.steps.find((s) => plan.rates[s.key as LearnedStepKey] === 0)
  if (plan.dollars === null) return <p className="m-0 text-ui-base">Type a goal to see what it takes.</p>
  if (plan.dollars === 0) return <p className="m-0 text-ui-base">{plan.target.label} is already at its goal. Try a bigger one, or plan next month.</p>
  if (plan.target.workdays === 0) return <p className="m-0 text-ui-base">No working days are left in {plan.target.label}. Plan next month instead.</p>
  if (!known) return <p className="m-0 text-ui-base">Too few sales to know your average sale. Type one to see what {usd(plan.dollars)} takes.</p>
  return (
    <div>
      <p className="m-0 text-ui-base font-semibold">{usd(plan.dollars)} over {plural(plan.target.workdays, 'working day')} takes:</p>
      <table className="mt-1 w-full border-collapse text-ui-base tabular-nums">
        <thead><tr className="border-b border-surface-line text-right text-ui-sm"><th scope="col" className="py-2 text-left"><span className="sr-only left-0">What</span></th><th scope="col" className="px-1 py-2">In all</th><th scope="col" className="px-1 py-2">A working day</th><th scope="col" className="py-2 pl-1">You do now</th></tr></thead>
        <tbody>{plan.stages!.map((s) => {
          const l = stageLine(s, data.pace[s.stage]?.now)
          return <tr key={s.stage} className="border-b border-surface-line text-right"><th scope="row" className="py-2 pr-2 text-left font-semibold">{STAGE_LABEL[s.stage]}</th><td className="px-1">{l.need}</td><td className="px-1 font-semibold">{l.each}</td><td className="pl-1">{l.pace ?? '–'}</td></tr>
        })}</tbody>
      </table>
      {zero ? <p className="m-0 mt-2 text-ui-base">At 0% for &ldquo;{STEP_LABEL[zero.key].toLowerCase()}&rdquo;, nothing gets through, however many you do.</p> : missing && plan.stages!.some((s) => s.total === null) ? <p className="m-0 mt-2 text-ui-base">Not enough yet to know &ldquo;{STEP_LABEL[missing.key].toLowerCase()}&rdquo;. Type a percent to finish the list.</p> : null}
      {first === 'doors' && start?.total != null ? <p className="m-0 mt-2 text-ui-sm">Doors needed if every one of those inspections is set at a door.</p> : null}
      {start?.perDay != null && best && best.perDay > 0 && start.perDay > best.perDay * 1.05 ? <p className="m-0 mt-2 text-ui-base">That is more {first === 'doors' ? 'doors' : 'quotes'} a day than your best quarter ({Math.round(best.perDay * 10) / 10} in {best.label}). More {first === 'doors' ? 'doors' : 'quotes'} alone will not get there at today&apos;s rates.</p> : null}
      <div className="mt-3 flex flex-wrap items-end gap-x-3 gap-y-2">
        <Field label={first === 'doors' ? 'Or try doors a day' : 'Or try quotes a day'} className="w-40">
          {(p) => <Input {...p} inputMode="decimal" value={tryDoors ?? String(Math.round((nowPace?.now ?? 0) * 10) / 10)} onChange={(e) => onTry(e.target.value)} />}
        </Field>
        <p className="m-0 flex min-h-[44px] min-w-0 flex-1 items-center text-ui-base">{brings === null ? (zero ? 'brings nothing at 0%.' : 'Needs every rate above.') : <span>brings about <strong>{about(brings)}</strong> over those {plural(plan.target.workdays, 'day')}.</span>}</p>
      </div>
    </div>
  )
}

/** 4. One group of open deals; it opens exactly those deals. */
function Deals({ row }: { row: DealRow }) {
  const quiet = row.key.startsWith('quiet') || row.key === 'said_no'
  const label = forecastRowLabel(row.key).replace(/^Gone quiet: /, '')
  return (
    <li className="border-b border-surface-line last:border-0">
      <Link href={forecastRowHref(row.key)} className="flex min-h-[44px] items-center justify-between gap-3 py-2 text-ink">
        <span className="min-w-0">
          <span className="block text-ui-base font-semibold">{label.charAt(0).toUpperCase() + label.slice(1)}</span>
          <span className="block text-ui-sm">{quiet ? (row.key === 'said_no' ? 'Mark them lost to clear them' : row.lastTouch ? `Last touched ${formatDateShort(new Date(row.lastTouch).toISOString())}` : '') : dealWorth(row)}</span>
        </span>
        <span className="shrink-0 text-right text-ui-base tabular-nums"><strong>{plural(row.count, 'deal')}</strong>{!quiet && row.worth !== null ? <span className="block text-ui-sm">about {about(row.worth)}</span> : null}</span>
      </Link>
    </li>
  )
}
