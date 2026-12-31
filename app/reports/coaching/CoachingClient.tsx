'use client'

import { seriesColor } from '@/lib/color-code'
import { CLOSE_RATE_NOTE, closeRateHint, closeRateText, type CloseRate } from '@/lib/coaching-rate'
import { chartRows, type CoachingSeries } from '@/lib/coaching-trend'
import { NO_GOALS, type CoachingGoals, type WorkOn } from '@/lib/coaching-goal'
import { PersonMonth, type KeptMonth } from '@/components/coaching/PersonMonth'
import { CrewCoaching } from '@/components/coaching/CrewCoaching'
import { Segmented } from '@/components/ui/segmented'
import { AllReportsButton } from '@/components/reports/AllReportsButton'
import { Button } from '@/components/ui/button'
import { ReportHeader } from '@/components/reports/ReportHeader'
import { PageShell } from '@/components/ui/page-shell'
import { StatTiles } from '@/components/ui/stat-tiles'
import { Card } from '@/components/ui/card'
import { Input, Select } from '@/components/ui/field'
import { useEffect, useRef, useState, useCallback, useMemo } from 'react'
import { useOrgBrandNames } from '@/hooks/useOrgFeatures'
import { coachingPersonSheet, coachingTeamSheet } from '@/lib/reporting/screen-sheets'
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
  /** Matched sit by sit (lib/coaching-rate.ts); not of the period on screen. */
  close?: CloseRate
  /** Sets inspections for others (the boards' own rule): counted by what they set, with no close rate. */
  setter?: boolean
  /** Quotes sent, at a company that sells by quote; `close` is then how many get approved. */
  quotes?: number
  workOn?: WorkOn
  id: string
  name: string
  role: string
  team_id?: string | null
  region_id?: string | null
  region_name?: string | null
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

/** The counts a row shows, in order: a setter's by what they set, a closer's by what was booked for them, a company's that quotes by its quotes. */
type Column = { label: string; of: (m: MemberTrend) => number; color: number }
const SITS: Column = { label: 'Sits', of: (m) => m.totals.sits, color: 1 }
const SALES: Column = { label: 'Sales', of: (m) => m.totals.sales, color: 2 }
const columnsFor = (kind: 'closers' | 'setters' | 'quotes'): Column[] =>
  kind === 'setters' ? [{ label: 'Set', of: (m) => m.totals.sets, color: 0 }, SITS]
    : kind === 'quotes' ? [{ label: 'Quotes sent', of: (m) => m.quotes ?? 0, color: 0 }, SALES]
    : [{ label: 'Booked', of: (m) => m.totals.booked, color: 0 }, SITS, SALES]
/** Each column's name in a period's own counts, for the chart. */
const CHART_KEY: Record<string, string> = { Set: 'sets', Booked: 'booked', 'Quotes sent': 'quotes', Sits: 'sits', Sales: 'sales' }
/** One color per measure, the chart's own, as a dot: the words and numbers stay black. */
function Dot({ color }: { color: number }) {
  return <span aria-hidden="true" className="mr-1.5 inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: seriesColor(color) }} />
}

/** Something to do, not how it stands ("On track"). */
const isTask = (m: MemberTrend) => !!m.workOn?.task

/** Who needs help first; then most sales (most set, for setters), the better rate, the name. */
const byNeed = (a: MemberTrend, b: MemberTrend) =>
  (a.workOn?.rank ?? 9) - (b.workOn?.rank ?? 9) || (a.setter && b.setter ? b.totals.sets - a.totals.sets : b.totals.sales - a.totals.sales) || (b.close?.rate ?? -1) - (a.close?.rate ?? -1) || a.name.localeCompare(b.name)

/**
 * The ONE table (closers, setters, and regions for an admin): every row opens that record. One line per row from 640px; on a phone
 * the name over its counts and what to work on, with the rate on the right.
 */
function CoachTable({ label, rows, kind, under, onOpen }: {
  label: string
  rows: MemberTrend[]
  kind: 'closers' | 'setters' | 'quotes'
  under?: (m: MemberTrend) => string
  onOpen: (m: MemberTrend) => void
}) {
  if (!rows.length) return null
  const columns = columnsFor(kind)
  const rate = kind === 'setters' ? null : kind === 'quotes' ? 'Approved' : 'Close rate'
  const work = rows.some((m) => m.workOn)
  const grid = { gridTemplateColumns: `minmax(0,1.3fr) repeat(${columns.length + (rate ? 1 : 0)}, 6rem)${work ? ' minmax(0,1fr)' : ''}` }
  return (
    <Card className="overflow-hidden">
      <div aria-hidden="true" style={grid} className="hidden gap-x-3 border-b border-surface-line px-4 py-2 text-ui-sm font-semibold text-ink sm:grid">
        <span>{label}</span>
        {columns.map((c) => <span key={c.label} className="text-right"><Dot color={c.color} />{c.label}</span>)}
        {rate ? <span className="text-right">{rate}</span> : null}
        {work ? <span className="pl-3">Work on</span> : null}
      </div>
      <h2 className="m-0 px-4 pt-3 text-ui-base font-semibold text-ink sm:sr-only">{label}</h2>
      <ol aria-label={label} className="m-0 list-none p-0">
        {[...rows].sort(byNeed).map((m) => (
          <li key={m.id} className="border-b border-surface-line last:border-b-0">
            <button type="button" onClick={() => onOpen(m)} className="block min-h-[64px] w-full px-4 py-2 text-left text-ui-base text-ink hover:bg-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:min-h-[52px]">
              <span className="hidden items-center gap-x-3 sm:grid" style={grid}>
                <span className="min-w-0">
                  <span className="block break-words font-semibold">{m.name}</span>
                  {under?.(m) ? <span className="block text-ui-sm capitalize">{under(m)}</span> : null}
                </span>
                {columns.map((c) => <span key={c.label} className="text-right tabular-nums"><span className="sr-only">{c.label} </span>{c.of(m)}</span>)}
                {rate ? <span className="text-right font-semibold tabular-nums"><span className="sr-only">{rate} </span>{closeRateText(m.close)}</span> : null}
                {work ? <span className="min-w-0 break-words pl-3">{isTask(m) ? <span className="sr-only">Work on </span> : null}{m.workOn?.label}{m.workOn?.note ? <span className="block text-ui-sm">{m.workOn.note}</span> : null}</span> : null}
              </span>
              <span className="block sm:hidden">
                <span className="block break-words font-semibold">{m.name}</span>
                {under?.(m) ? <span className="block text-ui-sm capitalize">{under(m)}</span> : null}
                {m.workOn ? <span className="block">{isTask(m) ? 'Work on: ' : ''}{m.workOn.label}{m.workOn.note ? <span className="block text-ui-sm">{m.workOn.note}</span> : null}</span> : null}
                <span className="block text-ui-sm tabular-nums">{[...columns.map((c) => `${c.label} ${c.of(m)}`), ...(rate ? [`${rate} ${closeRateText(m.close)}`] : [])].join(' · ')}</span>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </Card>
  )
}

/** A group's totals as number tiles, with its rate, and the way into its trend chart. */
function TeamTiles({ total, open, onOpen }: { total: MemberTrend; open: string; onOpen: () => void }) {
  const { close } = total
  const quotes = total.quotes !== undefined
  return (
    <div>
      <StatTiles compact big tiles={[
        ...columnsFor(quotes ? 'quotes' : 'closers').map((c) => ({ key: c.label, label: c.label, value: c.of(total) })),
        { key: 'close', label: quotes ? 'Approved' : 'Close rate', value: closeRateText(close), hint: quotes ? closeRateHint(close, 'quotes', 'approved') : closeRateHint(close), keepHint: true },
      ]} />
      <Button variant="secondary" className="mt-2" onClick={onOpen}>{open}</Button>
    </div>
  )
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
const groupRow = (series: CoachingSeries & { close?: CloseRate }, id: string, name: string, role: string): MemberTrend => ({ ...series, id, name, role })

const LOAD_FAILED = 'The numbers could not be loaded. Try again.'

export default function CoachingClient({
  currentUserId,
  currentUserName,
  currentUserRole,
  isManager,
  tabs = null,
  canReports = false,
  canExport = false,
  crews = false,
  initialView = 'sales',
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
  /** The company clocks its own crews and this person may see them: the Sales | Crews switch (server decides). */
  crews?: boolean
  initialView?: 'sales' | 'crews'
}) {
  const company = useOrgBrandNames().name
  const [lookback, setLookback] = useState<Lookback>('3mo')
  const [members, setMembers] = useState<MemberTrend[]>([])
  const [viewerRegion, setViewerRegion] = useState<{ id: string; name: string } | null>(null)
  const [team, setTeam] = useState<(CoachingSeries & { close?: CloseRate }) | null>(null)
  const [regions, setRegions] = useState<Record<string, CoachingSeries & { close?: CloseRate }>>({})
  const [loading, setLoading] = useState(true)
  const [selectedMember, setSelectedMember] = useState<MemberTrend | null>(null)
  const [view, setView] = useState<'sales' | 'crews'>(initialView)
  const onCrews = crews && view === 'crews'
  const [openCrew, setOpenCrew] = useState<string | null>(null)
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

  /** One person's month, kept for a few minutes while this page is open. */
  const kept = useRef(new Map<string, KeptMonth>())

  /** The newest request of each kind: an older, slower answer is dropped. */
  const goalsAsk = useRef(0)
  const trendAsk = useRef(0)

  /** `quiet` = the same page again after a goal was saved: what is on screen stays until the new answer is here, and if none comes. */
  const loadTrend = useCallback(async (lb: Lookback, quiet = false) => {
    const ask = ++trendAsk.current
    if (!quiet) setLoading(true)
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
      if (quiet) return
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
      // The table's "Work on" follows the goal too.
      if (isManager) loadTrend(lookback, true)
    } catch (e) {
      if (open === goalsAsk.current) setSaveNote(`Not saved. ${e instanceof Error ? e.message : 'Try again.'}`)
    } finally {
      setSavingGoals(false)
    }
  }

  const memberForCalc = selectedMember || (members.find(m => m.id === currentUserId) ?? members[0])

  const displayName = selectedMember
    ? selectedMember.id === TEAM_COMBINED_ID
      ? 'Team (combined)'
      : selectedMember.name
    : currentUserName

  const regionDrillTitle =
    selectedRegionId && adminRegionSections.find(s => s.key === selectedRegionId)?.displayName

  const under = (m: MemberTrend) => [m.role.replace(/_/g, ' '), isAdmin && !selectedRegionId ? m.region_name : null].filter(Boolean).join(' · ')
  const drilled = !onCrews && !!(selectedMember || selectedRegionId)
  /** A company that sells by quote is counted in quotes. */
  const quotes = members.some((m) => m.quotes !== undefined)
  /** Only what they do: someone who sells without inspections has no line of zeros for them. */
  const noVisits = !!memberForCalc && !memberForCalc.totals.booked && !memberForCalc.totals.sits && memberForCalc.totals.sales > 0
  const chart = columnsFor(memberForCalc?.setter ? 'setters' : memberForCalc?.quotes !== undefined ? 'quotes' : 'closers').filter((c) => !(noVisits && (c.label === 'Booked' || c.label === 'Sits')))
  // What the Export menu writes: one person's periods when a person is open, else the ranked reps on screen.
  const exportSheet = loading || trendError ? undefined : (): ExportSheet => {
    const head = { company, dates: LOOKBACK_OPTIONS.find((o) => o.value === lookback)?.label }
    const one = selectedMember ?? (isManager ? null : members[0])
    if (one) return coachingPersonSheet(one, head)
    const reps = [...(selectedRegionId ? membersInRegionView : members)].sort(byNeed)
    const all = selectedRegionId ? regionDrillCombined : teamCombined
    return coachingTeamSheet(reps, all, { ...head, title: selectedRegionId ? `Team Coaching: ${regionDrillTitle || 'Region'}` : 'Team Coaching' })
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
        title={onCrews ? 'Reports' : selectedMember
          ? selectedMember.id === TEAM_COMBINED_ID ? 'Team (combined)' : selectedMember.name
          : selectedRegionId ? regionDrillTitle || 'Region' : 'Reports'}
        line={onCrews ? 'Each crew, judged by the size of its jobs.' : selectedMember
          ? selectedMember.id === TEAM_COMBINED_ID
            ? isRegionalManager && viewerRegion ? `Everyone in ${viewerRegion.name}, added together` : 'Everyone you coach, added together'
            : isCoachingAggregateId(selectedMember.id) ? 'This region, added together' : selectedMember.role.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
          : selectedRegionId ? `${membersInRegionView.length} rep${membersInRegionView.length === 1 ? '' : 's'} in this region` : 'Who needs help first, and what to work on.'}
        aside={canReports && !drilled ? <AllReportsButton /> : undefined}
        tabs={crews ? (
          <>
            {tabs}
            <Segmented label="Coach" value={view} onChange={setView} items={[{ value: 'sales', label: 'Sales' }, { value: 'crews', label: 'Crews' }]} className="self-start" />
          </>
        ) : tabs}
        dates={onCrews ? undefined :
          <Select aria-label="Period" value={lookback} onChange={e => setLookback(e.target.value as Lookback)} className="w-full sm:w-52">
            {LOOKBACK_OPTIONS.map(o => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </Select>
        }
        exports={exportSheet && !onCrews ? { canExport, sheet: exportSheet } : undefined}
      />

      {onCrews ? <CrewCoaching openId={openCrew} onOpen={setOpenCrew} /> : <>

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
            {quotes ? null : <p className="text-ui-sm text-ink">{CLOSE_RATE_NOTE}</p>}
            {showAdminRegionCards && !selectedRegionId ? (
              <CoachTable
                label="Regions"
                kind={quotes ? 'quotes' : 'closers'}
                rows={adminRegionSections.flatMap(sec => (sec.combined ? [{ ...sec.combined, name: sec.displayName }] : []))}
                onOpen={(m) => setSelectedRegionId(m.id.slice(REGION_COMBINED_PREFIX.length))}
              />
            ) : null}
            <CoachTable label={quotes ? 'People' : 'Closers'} kind={quotes ? 'quotes' : 'closers'} rows={membersInRegionView.filter((m) => !m.setter)} under={under} onOpen={setSelectedMember} />{/* roofing-ok: closers only where the company inspects */}
            <CoachTable label="Setters" kind="setters" rows={membersInRegionView.filter((m) => m.setter)} under={under} onOpen={setSelectedMember} />{/* roofing-ok: shown only when someone sets for others */}
          </div>
        )
      )}

      {/* One person (or a group): this month and what the goal takes first, then the trend, then the goal's own numbers. */}
      {(selectedMember || !isManager) && !(trendError && !loading) && (
        <>
          {!isCoachingAggregateId(selectedMember?.id) ? (
            <PersonMonth
              userId={selectedMember?.id || currentUserId}
              kept={kept.current}
              self={(selectedMember?.id || currentUserId) === currentUserId}
              goals={goalsFor === (selectedMember?.id || currentUserId) ? goals : null}
              commissionRate={commissionRate}
            />
          ) : null}

          {/* Line chart */}
          <Card className="p-4 sm:p-6">
            <h2 className="text-sm font-semibold text-gray-700 mb-4">
              Performance Trend — {displayName}
            </h2>
            {loading ? (
              <div className="h-64 animate-pulse bg-gray-100 rounded-lg" />
            ) : (
              <ResponsiveContainer width="100%" height={280}>
                <LineChart data={chartRows(memberForCalc?.buckets ?? [])} margin={{ top: 4, right: 44, bottom: 0, left: -16 }}>
                  <CartesianGrid strokeDasharray="3 3" className="[&_line]:stroke-surface-line" />
                  <XAxis dataKey="label" tick={{ fontSize: 13, fill: 'rgb(var(--p-t-ink, 44 44 42))' }} />
                  <YAxis tick={{ fontSize: 13, fill: 'rgb(var(--p-t-ink, 44 44 42))' }} allowDecimals={false} />
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: 13 }} formatter={(v) => <span className="text-ink">{v}</span>} />
                  {chart.map((c) => <Line key={c.label} type="monotone" dataKey={CHART_KEY[c.label]} stroke={seriesColor(c.color)} strokeWidth={2} dot={{ r: 3 }} name={c.label} />)}
                  {chart.map((c) => <Line key={`${c.label} so far`} dataKey={`${CHART_KEY[c.label]}SoFar`} stroke={seriesColor(c.color)} strokeWidth={2} dot={{ r: 5, fill: seriesColor(c.color) }} legendType="none" name={`${c.label} so far`} />)}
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
                        <label className="block text-ui-sm font-medium text-ink mb-1">
                          Close rate %
                        </label>
                        <Input
                          type="number"
                          min={0} max={100}
                          value={goals.close_rate_override ?? ''}
                          placeholder="Own rate"
                          onChange={e => setGoals(g => ({ ...g, close_rate_override: e.target.value ? Number(e.target.value) : null }))}
                        />
                      </div>
                      <div>
                        <label className="block text-ui-sm font-medium text-ink mb-1">
                          Sit rate %
                        </label>
                        <Input
                          type="number"
                          min={0} max={100}
                          value={goals.stick_rate_override ?? ''}
                          placeholder="Own rate"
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
      </>}
    </PageShell>
  )
}
