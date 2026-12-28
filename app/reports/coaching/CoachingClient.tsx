'use client'

import { seriesColor } from '@/lib/color-code'
import { sitRate, type CoachingSeries } from '@/lib/coaching-trend'
import { AllReportsButton } from '@/components/reports/AllReportsButton'
import { Button } from '@/components/ui/button'
import { ReportHeader } from '@/components/reports/ReportHeader'
import { PageShell } from '@/components/ui/page-shell'
import { StatTiles } from '@/components/ui/stat-tiles'
import { Card } from '@/components/ui/card'
import { Input, Select } from '@/components/ui/field'
import { useEffect, useRef, useState, useCallback, useMemo } from 'react'
import { useOrgBrandNames } from '@/hooks/useOrgFeatures'
import type { ExportSheet } from '@/lib/xlsx-export'
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts'

type Lookback = '4w' | '2mo' | '3mo' | '6mo' | '12mo' | 'ytd' | 'prev_quarter'

type MemberTrend = CoachingSeries & {
  id: string
  name: string
  role: string
  team_id?: string | null
  region_id?: string | null
  region_name?: string | null
}

type CoachingGoals = {
  annual_income_goal: number | null
  avg_deal_value: number | null
  working_days_per_week: number
  working_weeks_per_year: number
  close_rate_override: number | null
  stick_rate_override: number | null
  commission_rate_override: number | null
}

const LOOKBACK_OPTIONS: { value: Lookback; label: string }[] = [
  { value: '4w', label: '4 weeks' },
  { value: '2mo', label: '2 months' },
  { value: '3mo', label: '3 months' },
  { value: '6mo', label: '6 months' },
  { value: '12mo', label: '12 months' },
  { value: 'ytd', label: 'Year to date' },
  { value: 'prev_quarter', label: 'Last quarter' },
]

const TREND_WORD = { up: 'Up', down: 'Down', flat: 'Steady' } as const
/** The trend in a word: an arrow on a card means "go", never "no change". */
function Trend({ trend }: { trend: 'up' | 'down' | 'flat' }) {
  return <span className="text-ui-sm font-semibold text-ink">{TREND_WORD[trend]}</span>
}

/** One color per measure, the chart's own, as a dot: the words and numbers stay black. */
const MEASURE = { Sales: 2, Sits: 1, Sets: 0 } as const
function Dot({ of }: { of: keyof typeof MEASURE }) {
  return <span aria-hidden="true" className="mr-1.5 inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: seriesColor(MEASURE[of]) }} />
}

const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—')
const sitPct = (t: CoachingSeries['totals']) => { const r = sitRate(t.sits, t.booked); return r === null ? '—' : `${r}%` }
/** Most sales first; a tie goes to the better close rate, then the name. */
const byRank = (a: MemberTrend, b: MemberTrend) =>
  b.totals.sales - a.totals.sales || b.totals.sales / (b.totals.sits || 1) - a.totals.sales / (a.totals.sits || 1) || a.name.localeCompare(b.name)

const COLUMNS = 'sm:grid-cols-[2rem_minmax(0,1fr)_repeat(3,4.5rem)_repeat(2,6rem)_4.5rem]'
/**
 * The ONE ranked table (reps, and regions for an admin): every row opens that record. One line per row from 640px; on a phone
 * the name over its counts, with close rate and trend on the right.
 */
function RankTable({ label, first, rows, under, onOpen }: {
  label: string
  first: string
  rows: MemberTrend[]
  under?: (m: MemberTrend) => string
  onOpen: (m: MemberTrend) => void
}) {
  const ranked = [...rows].sort(byRank)
  return (
    <Card className="overflow-hidden">
      <div aria-hidden="true" className={`hidden gap-x-3 border-b border-surface-line px-4 py-2 text-ui-sm font-semibold text-ink sm:grid ${COLUMNS}`}>
        <span />
        <span>{first}</span>
        {(['Sets', 'Sits', 'Sales'] as const).map((of) => <span key={of} className="whitespace-nowrap text-right"><Dot of={of} />{of}</span>)}
        <span className="text-right">Sit rate</span>
        <span className="text-right">Close rate<span className="block font-normal">of sits</span></span>
        <span className="text-right">Trend</span>
      </div>
      <ol aria-label={label} className="m-0 list-none p-0">
        {ranked.map((m, i) => (
          <li key={m.id} className="border-b border-surface-line last:border-b-0">
            <button
              type="button"
              onClick={() => onOpen(m)}
              className={`grid min-h-[64px] w-full grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-3 px-4 py-2 text-left text-ui-base text-ink hover:bg-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:min-h-[52px] ${COLUMNS}`}
            >
              <span className="tabular-nums">{i + 1}</span>
              <span className="min-w-0">
                <span className="block break-words font-semibold">{m.name}</span>
                {under?.(m) ? <span className="block text-ui-sm capitalize">{under(m)}</span> : null}
                <span className="block text-ui-sm tabular-nums sm:hidden">Sets {m.totals.sets} · Sits {m.totals.sits} · Sales {m.totals.sales}</span>
              </span>
              <span className="hidden text-right tabular-nums sm:block"><span className="sr-only">Sets </span>{m.totals.sets}</span>
              <span className="hidden text-right tabular-nums sm:block"><span className="sr-only">Sits </span>{m.totals.sits}</span>
              <span className="hidden text-right font-bold tabular-nums sm:block"><span className="sr-only">Sales </span>{m.totals.sales}</span>
              <span className="hidden text-right tabular-nums sm:block"><span className="sr-only">Sit rate </span>{sitPct(m.totals)}</span>
              <span className="text-right tabular-nums">
                <span className="block whitespace-nowrap font-semibold">{pct(m.totals.sales, m.totals.sits)}<span className="font-normal sm:sr-only"> close</span></span>
                <span className="block text-ui-sm sm:hidden">{TREND_WORD[m.trend]}</span>
              </span>
              <span className="hidden text-right sm:block"><Trend trend={m.trend} /></span>
            </button>
          </li>
        ))}
      </ol>
    </Card>
  )
}

/** A group's totals as number tiles, with its close rate, and the way into its trend chart. */
function TeamTiles({ total, open, onOpen }: { total: MemberTrend; open: string; onOpen: () => void }) {
  const { sets, sits, sales } = total.totals
  return (
    <div>
      <StatTiles compact big tiles={[
        { key: 'sets', label: 'Sets', value: sets },
        { key: 'sits', label: 'Sits', value: sits },
        { key: 'sales', label: 'Sales', value: sales },
        { key: 'close', label: 'Close rate', value: pct(sales, sits), hint: `Sales of sits · ${TREND_WORD[total.trend]}` },
      ]} />
      <Button variant="secondary" className="mt-2" onClick={onOpen}>{open}</Button>
    </div>
  )
}

function calcTargets(goals: CoachingGoals, commissionRate: number | null, liveClose: number, liveStick: number) {
  const {
    annual_income_goal,
    avg_deal_value,
    working_days_per_week,
    working_weeks_per_year,
    close_rate_override,
    stick_rate_override,
    commission_rate_override,
  } = goals

  if (!annual_income_goal || annual_income_goal <= 0) return null

  // Use comp plan rate first, then manual override, then 0
  const effectiveCommission = commissionRate ?? commission_rate_override ?? 0
  const effectiveClose = (close_rate_override ?? liveClose) / 100
  const effectiveStick = (stick_rate_override ?? liveStick) / 100

  const commissionPerSale =
    avg_deal_value && effectiveCommission > 0
      ? avg_deal_value * (effectiveCommission / 100)
      : null

  if (!commissionPerSale || commissionPerSale <= 0) return null

  const salesPerYear = annual_income_goal / commissionPerSale
  const weeksPerYear = working_weeks_per_year || 50
  const daysPerWeek = working_days_per_week || 5
  const salesPerMonth = salesPerYear / 12
  const salesPerWeek = salesPerYear / weeksPerYear

  const sitsPerMonth = effectiveClose > 0 ? salesPerMonth / effectiveClose : null
  const sitsPerWeek = effectiveClose > 0 ? salesPerWeek / effectiveClose : null

  const setsPerWeek = sitsPerWeek && effectiveStick > 0 ? sitsPerWeek / effectiveStick : null
  const setsPerDay = setsPerWeek ? setsPerWeek / daysPerWeek : null

  return {
    salesPerYear: Math.ceil(salesPerYear),
    salesPerMonth: Math.ceil(salesPerMonth),
    salesPerWeek: parseFloat(salesPerWeek.toFixed(1)),
    sitsPerMonth: sitsPerMonth ? Math.ceil(sitsPerMonth) : null,
    sitsPerWeek: sitsPerWeek ? parseFloat(sitsPerWeek.toFixed(1)) : null,
    setsPerWeek: setsPerWeek ? Math.ceil(setsPerWeek) : null,
    setsPerDay: setsPerDay ? parseFloat(setsPerDay.toFixed(1)) : null,
    commissionPerSale: Math.round(commissionPerSale),
  }
}

function fmt(n: number | null | undefined, decimals = 0) {
  if (n === null || n === undefined) return '—'
  return decimals > 0 ? n.toFixed(decimals) : String(n)
}

function GapBadge({ target, actual }: { target: number | null; actual: number }) {
  if (target === null) return <span className="text-sm text-ink">—</span>
  const pct = target > 0 ? Math.round((actual / target) * 100) : 0
  const color = pct >= 90 ? 'text-green-800' : pct >= 60 ? 'text-amber-900' : 'text-red-800'
  return <span className={`text-sm font-semibold ${color}`}>{pct}%</span>
}

/** Synthetic id for manager org-wide drill-down (not a real user) */
const TEAM_COMBINED_ID = '__team_combined__'

const UNASSIGNED_REGION_KEY = '__unassigned__'
const REGION_COMBINED_PREFIX = '__region_combined__:'

function regionCombinedId(regionKey: string) {
  return `${REGION_COMBINED_PREFIX}${regionKey}`
}

function isCoachingAggregateId(id?: string | null) {
  if (!id) return false
  return id === TEAM_COMBINED_ID || id.startsWith(REGION_COMBINED_PREFIX)
}

function regionGroupKey(m: MemberTrend) {
  return m.region_id ?? UNASSIGNED_REGION_KEY
}

/** A group's row from the route's own totals (each inspection, sit and sale once): never the rep rows added up. */
const groupRow = (series: CoachingSeries, id: string, name: string, role: string): MemberTrend => ({ ...series, id, name, role })

const LOAD_FAILED = 'The numbers could not be loaded. Try again.'
const NO_GOALS: CoachingGoals = {
  annual_income_goal: null,
  avg_deal_value: null,
  working_days_per_week: 5,
  working_weeks_per_year: 50,
  close_rate_override: null,
  stick_rate_override: null,
  commission_rate_override: null,
}

export default function CoachingClient({
  currentUserId,
  currentUserName,
  currentUserRole,
  isManager,
  tabs = null,
  canReports = false,
  canExport = false,
}: {
  currentUserId: string
  currentUserName: string
  currentUserRole: string
  isManager: boolean
  /** The Reports tab strip, shown under the header exactly as on /reports. */
  tabs?: React.ReactNode
  /** May open Reports: the All reports button, as on /reports. */
  canReports?: boolean
  /** reports:export, as the report files ask. */
  canExport?: boolean
}) {
  const company = useOrgBrandNames().name
  const [lookback, setLookback] = useState<Lookback>('3mo')
  const [members, setMembers] = useState<MemberTrend[]>([])
  const [viewerRegion, setViewerRegion] = useState<{ id: string; name: string } | null>(null)
  const [team, setTeam] = useState<CoachingSeries | null>(null)
  const [regions, setRegions] = useState<Record<string, CoachingSeries>>({})
  const [loading, setLoading] = useState(true)
  const [selectedMember, setSelectedMember] = useState<MemberTrend | null>(null)
  /** Admin: filtered view for one region’s reps */
  const [selectedRegionId, setSelectedRegionId] = useState<string | null>(null)

  // Goals state
  const [goals, setGoals] = useState<CoachingGoals>(NO_GOALS)
  const [commissionRate, setCommissionRate] = useState<number | null>(null)
  const [savingGoals, setSavingGoals] = useState(false)
  const [goalsSaved, setGoalsSaved] = useState(false)
  /** What went wrong, in the server's words: the numbers, the goals form's load, its last save. */
  const [trendError, setTrendError] = useState<string | null>(null)
  const [goalsError, setGoalsError] = useState<string | null>(null)
  const [saveNote, setSaveNote] = useState<string | null>(null)
  const [goalsLoaded, setGoalsLoaded] = useState(false)

  /** The newest request of each kind: an older, slower answer is dropped. */
  const goalsAsk = useRef(0)
  const trendAsk = useRef(0)

  const loadTrend = useCallback(async (lb: Lookback) => {
    const ask = ++trendAsk.current
    setLoading(true)
    setTrendError(null)
    try {
      const url = isManager
        ? `/api/coaching/trend?lookback=${lb}`
        : `/api/coaching/trend?lookback=${lb}&userId=${currentUserId}`
      const res = await fetch(url)
      const data = await res.json().catch(() => ({}))
      if (ask !== trendAsk.current) return
      // Never old numbers under a new period, and never a 0 for a read that failed.
      if (!res.ok) throw new Error(data.error || LOAD_FAILED)
      setMembers(data.members || [])
      setViewerRegion(data.viewerRegion ?? null)
      setTeam(data.team ?? null)
      setRegions(data.regions ?? {})
    } catch (e) {
      if (ask !== trendAsk.current) return
      console.error('[coaching trend]', e)
      setMembers([])
      setTeam(null)
      setRegions({})
      setTrendError(e instanceof Error && e.message ? e.message : LOAD_FAILED)
    } finally {
      if (ask === trendAsk.current) setLoading(false)
    }
  }, [isManager, currentUserId])

  /** Whose form is on the screen: set only by that person's own answer, and the only person a save may name. */
  const [goalsFor, setGoalsFor] = useState<string | null>(null)

  const loadGoals = useCallback(async (userId: string) => {
    const ask = ++goalsAsk.current
    setGoalsFor(null)
    // Another person's form never starts from the last one's numbers.
    setGoals(NO_GOALS)
    setCommissionRate(null)
    setGoalsError(null)
    setSaveNote(null)
    setGoalsSaved(false)
    try {
      const res = await fetch(`/api/coaching/goals?userId=${userId}`)
      const data = await res.json().catch(() => ({}))
      if (ask !== goalsAsk.current) return
      if (!res.ok) throw new Error(data.error || LOAD_FAILED)
      if (data.goals) {
        setGoals({
          annual_income_goal: data.goals.annual_income_goal,
          avg_deal_value: data.goals.avg_deal_value,
          working_days_per_week: data.goals.working_days_per_week ?? 5,
          working_weeks_per_year: data.goals.working_weeks_per_year ?? 50,
          close_rate_override: data.goals.close_rate_override,
          stick_rate_override: data.goals.stick_rate_override,
          commission_rate_override: data.goals.commission_rate_override ?? null,
        })
      }
      if (data.commissionRate !== undefined) setCommissionRate(data.commissionRate)
      setGoalsFor(userId)
      setGoalsLoaded(true)
    } catch (e) {
      if (ask !== goalsAsk.current) return
      console.error('[coaching goals load]', e)
      setGoalsError(e instanceof Error && e.message ? e.message : LOAD_FAILED)
      setGoalsLoaded(true)
    }
  }, [])

  useEffect(() => { loadTrend(lookback) }, [lookback, loadTrend])

  useEffect(() => {
    setSelectedRegionId(null)
    setSelectedMember(null)
  }, [lookback])

  useEffect(() => {
    if (isCoachingAggregateId(selectedMember?.id)) {
      goalsAsk.current++
      setGoalsFor(null)
      setGoalsLoaded(true)
      return
    }
    const uid = selectedMember?.id || currentUserId
    setGoalsLoaded(false)
    loadGoals(uid)
  }, [selectedMember, currentUserId, loadGoals])

  const isAdmin = currentUserRole === 'admin'
  const isRegionalManager = currentUserRole === 'regional_manager'

  const teamCombined = useMemo(() => (isManager && team && members.length ? groupRow(team, TEAM_COMBINED_ID, 'Team (combined)', 'team_total') : null), [isManager, team, members])

  const adminRegionSections = useMemo(() => {
    if (!isAdmin || members.length === 0) return []
    const by = new Map<string, MemberTrend[]>()
    for (const m of members) {
      const k = regionGroupKey(m)
      if (!by.has(k)) by.set(k, [])
      by.get(k)!.push(m)
    }
    return Array.from(by.entries())
      .map(([key, ms]) => {
        const displayName =
          key === UNASSIGNED_REGION_KEY
            ? 'Unassigned (no region)'
            : ms[0]?.region_name || 'Region'
        const combinedShort =
          key === UNASSIGNED_REGION_KEY ? 'Unassigned' : ms[0]?.region_name || 'Region'
        const series = regions[key === UNASSIGNED_REGION_KEY ? '' : key]
        const combined = series ? groupRow(series, regionCombinedId(key), `${combinedShort} (combined)`, 'region_total') : null
        return { key, displayName, members: ms, combined }
      })
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
  }, [isAdmin, members, regions])

  const showAdminRegionCards = isAdmin && adminRegionSections.length > 1

  const membersInRegionView = useMemo(() => {
    if (!selectedRegionId) return members
    return members.filter(m => regionGroupKey(m) === selectedRegionId)
  }, [members, selectedRegionId])

  const regionDrillCombined = useMemo(() => {
    if (!selectedRegionId || membersInRegionView.length === 0) return null
    return adminRegionSections.find(s => s.key === selectedRegionId)?.combined ?? null
  }, [selectedRegionId, membersInRegionView, adminRegionSections])

  async function saveGoals() {
    // Only the person these numbers were loaded for.
    const userId = goalsFor
    if (!userId || userId !== (selectedMember?.id || currentUserId)) return
    const open = goalsAsk.current
    setSavingGoals(true)
    setSaveNote(null)
    try {
      const res = await fetch('/api/coaching/goals', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, ...goals }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Try again.')
      if (open !== goalsAsk.current) return // someone else's form is open now
      setGoalsSaved(true)
      setTimeout(() => setGoalsSaved(false), 2000)
    } catch (e) {
      if (open === goalsAsk.current) setSaveNote(`Not saved. ${e instanceof Error ? e.message : 'Try again.'}`)
    } finally {
      setSavingGoals(false)
    }
  }

  // Derive live rates from trend data for the selected member
  const memberForCalc = selectedMember || (members.find(m => m.id === currentUserId) ?? members[0])
  const totalBooked = memberForCalc?.totals.booked ?? 0
  const totalSits = memberForCalc?.totals.sits ?? 0
  const totalSales = memberForCalc?.totals.sales ?? 0
  const liveStick = sitRate(totalSits, totalBooked) ?? 0
  const liveClose = totalSits > 0 ? Math.round((totalSales / totalSits) * 100) : 0

  const targets = calcTargets(goals, commissionRate, liveClose, liveStick)

  // Trailing averages, as a month (4 weeks and 2 months are bucketed by week, the target beside them is monthly)
  const recentBuckets = memberForCalc?.buckets.slice(-3) ?? []
  const perMonth = lookback === '4w' || lookback === '2mo' ? 4.33 : 1
  const monthly = (of: 'sets' | 'sits' | 'sales') => (recentBuckets.length ? (recentBuckets.reduce((s, b) => s + b[of], 0) / recentBuckets.length) * perMonth : 0)
  const avgSets = monthly('sets')
  const avgSits = monthly('sits')
  const avgSales = monthly('sales')

  const displayName = selectedMember
    ? selectedMember.id === TEAM_COMBINED_ID
      ? 'Team (combined)'
      : selectedMember.name
    : currentUserName

  const regionDrillTitle =
    selectedRegionId && adminRegionSections.find(s => s.key === selectedRegionId)?.displayName

  const under = (m: MemberTrend) => [m.role.replace(/_/g, ' '), isAdmin && !selectedRegionId ? m.region_name : null].filter(Boolean).join(' · ')
  const drilled = !!(selectedMember || selectedRegionId)
  // What the Export menu writes: one person's periods when a person is open, else the ranked reps on screen.
  const exportSheet = loading || trendError ? undefined : (): ExportSheet => {
    const dates = LOOKBACK_OPTIONS.find((o) => o.value === lookback)?.label
    const rate = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : null)
    const counts = (t: CoachingSeries['totals']) => [t.sets, t.sits, t.sales, sitRate(t.sits, t.booked), rate(t.sales, t.sits)]
    const measures: ExportSheet['columns'] = [{ label: 'Sets', type: 'number' }, { label: 'Sits', type: 'number' }, { label: 'Sales', type: 'number' }, { label: 'Sit rate', type: 'percent' }, { label: 'Close rate of sits', type: 'percent' }]
    const one = selectedMember ?? (isManager ? null : members[0])
    if (one) return { file: `coaching-${one.name}`, title: `Team Coaching: ${one.name}`, company, dates, columns: [{ label: 'Period' }, ...measures], rows: one.buckets.map((b) => [b.label, ...counts(b)]), totals: ['Total', ...counts(one.totals)] }
    const reps = [...(selectedRegionId ? membersInRegionView : members)].sort(byRank)
    const all = selectedRegionId ? regionDrillCombined : teamCombined
    return {
      file: 'team-coaching', title: selectedRegionId ? `Team Coaching: ${regionDrillTitle || 'Region'}` : 'Team Coaching', company, dates,
      columns: [{ label: 'Rep' }, ...measures, { label: 'Trend' }],
      rows: reps.map((m) => [m.name, ...counts(m.totals), TREND_WORD[m.trend]]),
      // Each inspection, sit and sale once, however many people are credited: not the rows added up.
      totals: all ? ['Team', ...counts(all.totals), TREND_WORD[all.trend]] : null,
    }
  }

  return (
    <PageShell>
      {drilled ? (
        <Button variant="secondary" className="self-start" onClick={() => { if (selectedMember) setSelectedMember(null); else setSelectedRegionId(null) }}>
          <span aria-hidden="true">←</span> Back
        </Button>
      ) : null}
      {/* The same top as every report page; a person or region opened from the table is named. */}
      <ReportHeader
        title={selectedMember
          ? selectedMember.id === TEAM_COMBINED_ID ? 'Team (combined)' : selectedMember.name
          : selectedRegionId ? regionDrillTitle || 'Region' : 'Reports'}
        line={selectedMember
          ? selectedMember.id === TEAM_COMBINED_ID
            ? isRegionalManager && viewerRegion ? `Everyone in ${viewerRegion.name}, added together` : 'Everyone you coach, added together'
            : isCoachingAggregateId(selectedMember.id) ? 'This region, added together' : selectedMember.role.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
          : selectedRegionId ? `${membersInRegionView.length} rep${membersInRegionView.length === 1 ? '' : 's'} in this region` : 'Sets, sits and sales, and who needs help.'}
        aside={canReports && !drilled ? <AllReportsButton /> : undefined}
        tabs={tabs}
        dates={
          <Select aria-label="Period" value={lookback} onChange={e => setLookback(e.target.value as Lookback)} className="w-full sm:w-52">
            {LOOKBACK_OPTIONS.map(o => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </Select>
        }
        exports={exportSheet ? { canExport, sheet: exportSheet } : undefined}
      />

      {trendError && !loading ? (
        <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
          <p role="alert" className="text-ui-base font-semibold text-ink">{trendError}</p>
          <Button variant="secondary" onClick={() => loadTrend(lookback)}>Try again</Button>
        </Card>
      ) : null}

      {/* Team overview: org (admin: + regions) or region drill-down */}
      {!selectedMember && isManager && !(trendError && !loading) && (
        loading ? (
          <Card className="h-40 animate-pulse" />
        ) : (selectedRegionId ? membersInRegionView : members).length === 0 ? (
          <p className="py-10 text-center text-ui-base text-ink">{selectedRegionId ? 'No reps in this region.' : 'No team members found.'}</p>
        ) : (
          <div className="space-y-4">
            {selectedRegionId
              ? regionDrillCombined && <TeamTiles total={regionDrillCombined} open="See the region’s trend" onOpen={() => setSelectedMember(regionDrillCombined)} />
              : teamCombined && <TeamTiles total={teamCombined} open={isRegionalManager ? 'See the region’s trend' : 'See the team’s trend'} onOpen={() => setSelectedMember(teamCombined)} />}
            {showAdminRegionCards && !selectedRegionId ? (
              <RankTable
                label="Regions"
                first="Region"
                rows={adminRegionSections.flatMap(sec => (sec.combined ? [{ ...sec.combined, name: sec.displayName }] : []))}
                onOpen={(m) => setSelectedRegionId(m.id.slice(REGION_COMBINED_PREFIX.length))}
              />
            ) : null}
            <RankTable label="Reps" first="Rep" rows={selectedRegionId ? membersInRegionView : members} under={under} onOpen={setSelectedMember} />
          </div>
        )
      )}

      {/* One person (or a group): pace against the goal first, then the trend, then the goal's own numbers. */}
      {(selectedMember || !isManager) && !(trendError && !loading) && (
        <>
          {!isCoachingAggregateId(selectedMember?.id) && (
            <Card className="p-4 sm:p-6">
              <h2 className="mb-3 text-ui-base font-semibold text-ink">What it takes</h2>
              {!goalsLoaded ? (
                <div className="h-24 animate-pulse rounded-lg bg-inset" />
              ) : (
                <div>
                  {!targets ? (
                    <p className="text-ui-base text-ink">Add an annual income goal, average deal value and commission rate under Your goal to see your pace.</p>
                  ) : (
                    <div className="space-y-1">
                      {/* Header row */}
                      <div className="grid grid-cols-4 gap-2 text-ui-sm font-semibold text-ink pb-1 border-b border-surface-line">
                        <span>Metric</span>
                        <span className="text-center">/ Month</span>
                        <span className="text-center">/ Week</span>
                        <span className="text-center">Pace</span>
                      </div>

                      {/* Sales */}
                      <div className="grid grid-cols-4 gap-2 items-center py-2 border-b border-surface-line">
                        <span className="text-sm font-medium text-ink"><Dot of="Sales" />Sales</span>
                        <span className="text-center text-sm font-semibold">{fmt(targets.salesPerMonth)}</span>
                        <span className="text-center text-sm">{fmt(targets.salesPerWeek, 1)}</span>
                        <div className="text-center">
                          <GapBadge target={targets.salesPerMonth} actual={avgSales} />
                        </div>
                      </div>

                      {/* Sits */}
                      <div className="grid grid-cols-4 gap-2 items-center py-2 border-b border-surface-line">
                        <span className="text-sm font-medium text-ink"><Dot of="Sits" />Sits</span>
                        <span className="text-center text-sm font-semibold">{fmt(targets.sitsPerMonth)}</span>
                        <span className="text-center text-sm">{fmt(targets.sitsPerWeek, 1)}</span>
                        <div className="text-center">
                          <GapBadge target={targets.sitsPerMonth} actual={avgSits} />
                        </div>
                      </div>

                      {/* Sets */}
                      <div className="grid grid-cols-4 gap-2 items-center py-2 border-b border-surface-line">
                        <span className="text-sm font-medium text-ink"><Dot of="Sets" />Sets</span>
                        <span className="text-center text-sm font-semibold">{fmt(targets.setsPerWeek ? Math.ceil(targets.setsPerWeek * 4.33) : null)}</span>
                        <span className="text-center text-sm">{fmt(targets.setsPerWeek)}</span>
                        <div className="text-center">
                          <GapBadge target={targets.setsPerWeek ? Math.ceil(targets.setsPerWeek * 4.33) : null} actual={avgSets} />
                        </div>
                      </div>

                      {/* Sets per day */}
                      {targets.setsPerDay !== null && (
                        <div className="grid grid-cols-4 gap-2 items-center py-2">
                          <span className="whitespace-nowrap text-sm font-medium text-ink"><Dot of="Sets" />Per day</span>
                          <span className="text-center text-sm text-ink">—</span>
                          <span className="text-center text-sm text-ink">—</span>
                          <span className="text-center text-sm font-bold text-ink">{fmt(targets.setsPerDay, 1)} sets</span>
                        </div>
                      )}

                      {/* Commission per sale callout */}
                      <div className="mt-3 p-3 bg-brand-50 rounded-lg text-sm text-brand-800">
                        <span className="font-semibold">${targets.commissionPerSale.toLocaleString()}/sale</span> estimated commission
                        · <span className="font-semibold">{targets.salesPerYear}</span> sales needed/year
                      </div>
                    </div>
                  )}
                </div>
              )}
            </Card>
          )}

          {/* Line chart */}
          <Card className="p-4 sm:p-6">
            <h2 className="text-sm font-semibold text-gray-700 mb-4">
              Performance Trend — {displayName}
            </h2>
            {loading ? (
              <div className="h-64 animate-pulse bg-gray-100 rounded-lg" />
            ) : (
              <ResponsiveContainer width="100%" height={280}>
                <LineChart data={memberForCalc?.buckets ?? []} margin={{ top: 4, right: 16, bottom: 0, left: -16 }}>
                  <CartesianGrid strokeDasharray="3 3" className="[&_line]:stroke-surface-line" />
                  <XAxis dataKey="label" tick={{ fontSize: 13, fill: 'rgb(var(--p-t-ink, 44 44 42))' }} />
                  <YAxis tick={{ fontSize: 13, fill: 'rgb(var(--p-t-ink, 44 44 42))' }} allowDecimals={false} />
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: 13 }} formatter={(v) => <span className="text-ink">{v}</span>} />
                  <Line type="monotone" dataKey="sets" stroke={seriesColor(0)} strokeWidth={2} dot={{ r: 3 }} name="Sets" />
                  <Line type="monotone" dataKey="sits" stroke={seriesColor(1)} strokeWidth={2} dot={{ r: 3 }} name="Sits" />
                  <Line type="monotone" dataKey="sales" stroke={seriesColor(2)} strokeWidth={2} dot={{ r: 3 }} name="Sales" />
                </LineChart>
              </ResponsiveContainer>
            )}
          </Card>

          {isCoachingAggregateId(selectedMember?.id) ? (
            <Card className="p-4 text-ui-base text-ink sm:p-6">
              <p className="mb-1 font-semibold">Goals are per person</p>
              <p>Go back and choose a rep to see or change their goal.</p>
            </Card>
          ) : (
            <Card className="p-4 sm:p-6">
              <h2 className="mb-3 text-ui-base font-semibold text-ink">{selectedMember && selectedMember.id !== currentUserId ? 'Their goal' : 'Your goal'}</h2>
              {!goalsLoaded ? (
                <div className="h-40 animate-pulse rounded-lg bg-inset" />
              ) : (
                <div>
                  <div className="grid grid-cols-1 gap-3 lg:grid-cols-3 lg:items-start">
                    <div>
                      <label className="block text-ui-sm font-medium text-ink mb-1">Annual income goal ($)</label>
                      <Input
                        type="number"
                        value={goals.annual_income_goal ?? ''}
                        onChange={e => setGoals(g => ({ ...g, annual_income_goal: e.target.value ? Number(e.target.value) : null }))}
                        placeholder="e.g. 150000"
                      />
                    </div>
                    <div>
                      <label className="block text-ui-sm font-medium text-ink mb-1">
                        Avg deal / contract value ($)
                      </label>
                      <Input
                        type="number"
                        value={goals.avg_deal_value ?? ''}
                        onChange={e => setGoals(g => ({ ...g, avg_deal_value: e.target.value ? Number(e.target.value) : null }))}
                        placeholder="e.g. 18500"
                      />
                    </div>

                    <div>
                      <label className="block text-ui-sm font-medium text-ink mb-1">
                        Commission rate %
                        {commissionRate && (
                          <span className="text-brand-700 ml-1">(comp plan: {commissionRate}%)</span>
                        )}
                      </label>
                      <Input
                        type="number"
                        min={0} max={100}
                        value={commissionRate ?? goals.commission_rate_override ?? ''}
                        readOnly={!!commissionRate}
                        onChange={e => !commissionRate && setGoals(g => ({ ...g, commission_rate_override: e.target.value ? Number(e.target.value) : null }))}
                        placeholder="e.g. 8"
                        className={commissionRate ? 'bg-inset cursor-not-allowed' : undefined}
                      />
                      {(commissionRate || goals.commission_rate_override) && goals.avg_deal_value && (
                        <p className="text-ui-sm text-ink mt-1">
                          ~${Math.round(goals.avg_deal_value * (commissionRate ?? goals.commission_rate_override ?? 0) / 100).toLocaleString()}/sale
                        </p>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-ui-sm font-medium text-ink mb-1">Days worked/week</label>
                        <Input
                          type="number"
                          min={1} max={7}
                          value={goals.working_days_per_week}
                          onChange={e => setGoals(g => ({ ...g, working_days_per_week: Number(e.target.value) }))}
                        />
                      </div>
                      <div>
                        <label className="block text-ui-sm font-medium text-ink mb-1">Weeks worked/year</label>
                        <Input
                          type="number"
                          min={1} max={52}
                          value={goals.working_weeks_per_year}
                          onChange={e => setGoals(g => ({ ...g, working_weeks_per_year: Number(e.target.value) }))}
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-ui-sm font-medium text-ink mb-1">
                          Close rate % <span className="text-ink">(live: {liveClose}%)</span>
                        </label>
                        <Input
                          type="number"
                          min={0} max={100}
                          value={goals.close_rate_override ?? liveClose}
                          onChange={e => setGoals(g => ({ ...g, close_rate_override: e.target.value ? Number(e.target.value) : null }))}
                        />
                      </div>
                      <div>
                        <label className="block text-ui-sm font-medium text-ink mb-1">
                          Sit rate % <span className="text-ink">(live: {liveStick}%)</span>
                        </label>
                        <Input
                          type="number"
                          min={0} max={100}
                          value={goals.stick_rate_override ?? liveStick}
                          onChange={e => setGoals(g => ({ ...g, stick_rate_override: e.target.value ? Number(e.target.value) : null }))}
                        />
                      </div>
                    </div>

                    <Button className="w-full lg:mt-6" onClick={saveGoals} disabled={savingGoals || !goalsFor}>
                      {goalsSaved ? 'Saved!' : savingGoals ? 'Saving…' : 'Save Goals'}
                    </Button>
                    {goalsError || saveNote ? <p role="alert" className="text-ui-base font-semibold text-ink">{goalsError ?? saveNote}</p> : null}
                  </div>
                </div>
              )}
            </Card>
          )}
        </>
      )}
    </PageShell>
  )
}
