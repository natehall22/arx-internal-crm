'use client'

import { createContext, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import Link from 'next/link'
import { ChevronRight, Flame, Medal, SlidersHorizontal, Trophy } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { GoalRing } from '@/components/ui/goal-ring'
import { Button } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { PhotoField } from '@/components/ui/photo-field'
import { Segmented } from '@/components/ui/segmented'
import { Avatar } from '@/components/team/TeamList'
import { useOrgFeatures, useOrgProfile, useOrgTimeZone } from '@/hooks/useOrgFeatures'
import { inspectionsSetLabel, roofingOr, t, type ClientOrgProfile } from '@/lib/org-profile'
import { CASH_ASK_OFFICE, isContestAdmin } from '@/lib/sisu-contest-rules'
import { POINTS_WAIT_DAYS } from '@/lib/sisu-work-points'
import type { User } from '@/lib/types/database'
import type {
  LiveMetrics,
  UserIncentiveGoal,
  HeatWithProgress,
  BadgeWithEarned,
} from '@/lib/incentive-metrics'
import {
  heatMetricLabel,
  formatReward,
  timeRemainingLabel,
  clamp100,
  formatDataRecency,
  computeOnPaceStatus,
  formatPayoutOnPayroll,
} from '@/lib/incentive-metrics'
import { Dialog, DialogContent, DialogTrigger } from '@/components/ui/dialog'
import { cn } from '@/lib/cn'
import { formatDate } from '@/lib/format'
import { heatDay } from '@/lib/sisu-heat-input'
import { CountTo } from '@/components/ui/count-to'
import { FillBar } from '@/components/ui/fill-bar'
import { useRankSlide } from '@/components/ui/use-rank-slide'
import { previousRankOrder } from '@/lib/count-motion'
import { isSetterLikeRole } from '@/lib/dashboard-setter-role'
import { LEADERBOARD_SCOPES, type LeaderboardScope } from '@/lib/dashboard-member-scope'
import {
  TIME_FRAMES,
  TIME_FRAME_PROSE_LABELS,
  TIME_FRAME_SELECT_LABELS,
  type TimeFrame,
} from '@/lib/time-frames'

/**
 * The company's words on this screen (industry profile): roofing keeps "Setters", "Closers" and "Inspections Set" exactly; a
 * service company reads "Field reps", "Salespeople" and its own appointment word (the same helpers as the dashboard scoreboard).
 * No provider (harness, tests) = roofing.
 */
export const SisuProfileContext = createContext<ClientOrgProfile | null>(null)
type SisuWords = { lane: (tab: string) => string; inspectionsSet: string; inspections: string; inspection: string; inspectionsTitle: string }
export function sisuWords(p: ClientOrgProfile | null): SisuWords {
  const rw = (roofing: string, other: string) => roofingOr(p, roofing, other)
  return {
    lane: (tab) => (tab === 'setters' ? rw('Setters', 'Field reps') : rw('Closers', 'Salespeople')),
    inspectionsSet: inspectionsSetLabel(p),
    inspections: rw('inspections', `${t(p, 'inspection').toLowerCase()}s`),
    inspection: rw('inspection', t(p, 'inspection').toLowerCase()),
    inspectionsTitle: rw('Inspections', `${t(p, 'inspection')}s`),
  }
}
function useSisuWords(): SisuWords {
  return sisuWords(useContext(SisuProfileContext))
}

function DataRecencyLabel({ asOf }: { asOf: Date | string | null | undefined }) {
  if (!asOf) return null
  return (
    <p className="text-sm font-medium uppercase tracking-wide text-gray-600">
      Updated {formatDataRecency(asOf)}
    </p>
  )
}

function OnPaceChip({ onPace, label }: { onPace: boolean | null; label: string }) {
  if (onPace === null) return null
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-1 text-sm font-semibold ${
        onPace
          ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
          : 'border-red-600 bg-red-50 text-red-700'
      }`}
    >
      {onPace ? 'On pace' : 'Behind pace'} · {label}
    </span>
  )
}

// ─── Icon helpers ──────────────────────────────────────────────────────────────

const BADGE_ICONS: Record<string, string> = {
  star: '⭐',
  fire: '🔥',
  trophy: '🏆',
  lightning: '⚡',
  diamond: '💎',
  crown: '👑',
  rocket: '🚀',
  target: '🎯',
  medal: '🥇',
  shield: '🛡️',
}

function badgeEmoji(iconKey: string): string {
  return BADGE_ICONS[iconKey] ?? '🏅'
}

type ProfileBadge = {
  id: string
  badge_id: string
  awarded_at: string
  by_hand: boolean
  note: string | null
  incentive_badges: Pick<BadgeWithEarned, 'name' | 'description' | 'icon_key' | 'color_hex' | 'image_url' | 'criteria_type' | 'criteria_value'>
}

function rankBubbleClass(entry: LeaderboardEntry, isCurrentUser: boolean) {
  if (entry.rank === 1) return 'medal-gold'
  if (entry.rank === 2) return 'medal-silver'
  if (entry.rank === 3) return 'medal-bronze'
  if (isCurrentUser) return 'bg-brand-700 text-white'
  return 'bg-gray-200 text-gray-700'
}

function formatRoleLabel(role: string) {
  return role.replace(/_/g, ' ')
}

const GIVEN = 'Given by a manager'

/**
 * What a badge takes, in one sentence. The badge's own description wins. "Knock ..." while it is still to get, "Knocked ..."
 * once the app awarded it from the count. A rule nothing counts by itself (app/api/sisu/sync) says a manager gives it,
 * after a description too: otherwise "10 of 10" could sit there and never arrive.
 */
export function badgeCriteriaHint(badge: BadgeWithEarned, words: SisuWords = sisuWords(null)): string {
  const n = Number(badge.criteria_value ?? 0)
  const byManager = (rule: string) => `${rule.replace(/[.!\s]+$/, '')}. A manager gives this one.`
  const own = badge.description?.trim()
  // What the app counts by itself (app/api/sisu/sync): the firsts, and the two milestones once they have a number.
  const appCounts = badge.criteria_type.startsWith('first_') || (n > 0 && (badge.criteria_type === 'doors_knocked_milestone' || badge.criteria_type === 'closed_sales_milestone'))
  if (own) return appCounts ? own : byManager(own)
  const counted = badge.earned && !badge.by_hand
  const sales = n === 1 ? 'sale' : 'sales'
  switch (badge.criteria_type) {
    case 'first_inspection_set':
      return counted ? `Set a first ${words.inspection}` : `Set your first ${words.inspection}`
    case 'first_closed_sale':
      return counted ? 'Closed a first sale' : 'Close your first sale'
    case 'doors_knocked_milestone':
      return n > 0 ? `${counted ? 'Knocked' : 'Knock'} ${n} doors in one week` : GIVEN
    case 'closed_sales_milestone':
      return n > 0 ? `${counted ? 'Closed' : 'Close'} ${n} ${sales} in one month` : GIVEN
    case 'inspections_set_milestone':
      return n > 0 ? byManager(`Set ${n} ${n === 1 ? words.inspection : words.inspections} in one week`) : GIVEN
    case 'streak_weekly_inspections':
      return n > 0 ? byManager(`Hit the weekly ${words.inspection} goal ${n} weeks in a row`) : GIVEN
    case 'streak_weekly_sales':
      return n > 0 ? byManager(`Hit the weekly sales goal ${n} weeks in a row`) : GIVEN
    case 'close_rate_threshold':
      return n > 0 ? byManager(`Reach a ${n}% close rate`) : GIVEN
    default:
      return GIVEN
  }
}

/** Every badge on screen: the card is a button that opens what the badge is, what it takes and, once earned, whose and when. */
function BadgeBox({ badge, whose, progress, className, style, children }: {
  badge: BadgeWithEarned
  /** Who earned it ("you" on your own screen). */
  whose: string
  /** How far along the viewer is, for one of their own still to get. */
  progress?: string | null
  className: string
  style?: CSSProperties
  children: ReactNode
}) {
  const words = useSisuWords()
  const zone = useOrgTimeZone()
  const rule = badgeCriteriaHint(badge, words)
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button type="button" aria-label={`About the ${badge.name} badge`} className={cn(className, 'min-h-tap focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent')} style={style}>
          {children}
        </button>
      </DialogTrigger>
      <DialogContent title={badge.name} titleClassName="break-words" showClose className="sm:max-w-sm">
        <div className="flex flex-col items-center gap-3 break-words text-center text-ui-base text-ink">
          <BadgeIcon badge={badge} size="lg" dimmed={!badge.earned} />
          <p className="font-semibold">{rule}</p>
          {badge.earned ? (
            <>
              <p>Earned by {whose}{badge.awarded_at ? ` on ${formatDate(heatDay(badge.awarded_at, zone))}` : ''}</p>
              {badge.by_hand && rule !== GIVEN ? <p>{GIVEN}</p> : null}
              {badge.note?.trim() ? <p>Note: {badge.note}</p> : null}
            </>
          ) : (
            <>
              <p>Not earned yet</p>
              {progress ? <p className="tabular-nums">{progress}</p> : null}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function EarnedTrophyBadge({ badge, whose }: { badge: BadgeWithEarned; whose: string }) {
  const zone = useOrgTimeZone()
  return (
    <BadgeBox
      badge={badge}
      whose={whose}
      className="min-w-0 rounded-2xl border p-3 sm:p-4 flex flex-col items-center gap-2 text-center bg-gradient-to-b from-white to-surface-subtle"
      style={{
        borderColor: `${badge.color_hex}66`,
        boxShadow: `0 0 20px ${badge.color_hex}20`,
      }}
    >
      <span
        className="block rounded-full ring-2 p-0.5"
        style={{ boxShadow: `0 0 12px ${badge.color_hex}40`, outlineColor: `${badge.color_hex}4D` }}
      >
        <BadgeIcon badge={badge} size="lg" />
      </span>
      <span className="w-full text-sm font-bold text-ink leading-tight break-words hyphens-auto line-clamp-3">{badge.name}</span>
      {badge.awarded_at && <span className="text-sm text-amber-800">Earned {formatDate(heatDay(badge.awarded_at, zone))}</span>}
      <span className="text-ui-sm font-semibold uppercase tracking-wide text-emerald-700 bg-emerald-50 border border-emerald-600 rounded-full px-2 py-0.5">
        EARNED
      </span>
    </BadgeBox>
  )
}

export function RepProfileModal({
  entry,
  onClose,
  byPoints = false,
}: {
  entry: LeaderboardEntry
  /** Opened from the points board: the ranked number is points. */
  byPoints?: boolean
  onClose: () => void
}) {
  const [badges, setBadges] = useState<ProfileBadge[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(false)

    fetch(`/api/sisu/badges?userId=${encodeURIComponent(entry.user_id)}`, {
      signal: controller.signal,
    })
      .then((res) => {
        if (!res.ok) throw new Error('Failed to load badges')
        return res.json()
      })
      .then((data: { badges?: ProfileBadge[] }) => {
        setBadges(data.badges ?? [])
      })
      .catch((err: unknown) => {
        // Ignore abort — modal was closed before fetch completed.
        if (err instanceof Error && err.name === 'AbortError') return
        setError(true)
      })
      .finally(() => {
        setLoading(false)
      })

    return () => {
      controller.abort()
    }
  }, [entry.user_id])

  const bubbleClass = rankBubbleClass(entry, false)
  const badgeCount = entry.badge_count ?? 0
  const words = useSisuWords()
  const showDoors = useOrgFeatures().canvassing
  const primaryLabel = byPoints ? 'Points' : isSetterLikeRole(entry.role) ? words.inspectionsTitle : 'Sales'

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent title="Rep profile" showClose className="gap-0 max-h-[85dvh]">
        <div className="mt-3 flex items-center gap-3 mb-5">
          <div
            className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-sm font-black ${bubbleClass}`}
          >
            #{entry.rank}
          </div>
          {entry.photo_url ? <Avatar name={entry.full_name} online={false} size="xl" photo={entry.photo_url} /> : null}
          <div className="min-w-0 flex-1">
            <p className="break-words text-lg font-black text-ink">{entry.full_name}</p>
            <span className="inline-flex mt-1 rounded-full border border-gray-300 bg-white px-2.5 py-0.5 text-sm font-semibold capitalize text-ink">
              {formatRoleLabel(entry.role)}
            </span>
          </div>
        </div>

        <div className={`grid gap-2 mb-6 ${showDoors ? 'grid-cols-3' : 'grid-cols-2'}`}>
          <StatChip label={primaryLabel} value={entry.primary_metric} />
          {showDoors && <StatChip label="Doors" value={entry.doors_knocked} />}
          <StatChip label="Badges" value={badgeCount} />
        </div>

        <h3 className="mb-3 flex items-center gap-2 text-sm font-black text-ink"><Trophy aria-hidden className="h-4 w-4" />Trophy Case</h3>

        {loading ? (
          <div className="grid grid-cols-3 gap-3">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="rounded-2xl border border-surface-line bg-white p-4 h-32 animate-pulse"
              />
            ))}
          </div>
        ) : error ? (
          <p className="text-sm text-gray-600 italic">Could not load badges.</p>
        ) : badges.length === 0 ? (
          <p className="text-sm text-gray-600 italic">No badges yet — on the climb.</p>
        ) : (
          <div className="grid grid-cols-3 gap-3">
            {badges.map((b) => (
              <EarnedTrophyBadge
                key={b.id}
                whose={entry.full_name}
                badge={{ ...b.incentive_badges, id: b.badge_id, org_id: '', is_active: true, sort_order: 0, created_at: '', updated_at: '', earned: true, awarded_at: b.awarded_at, by_hand: b.by_hand, note: b.note }}
              />
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

// ─── Progress bar ──────────────────────────────────────────────────────────────

function ProgressBar({
  pct,
  colorClass,
  height = 'h-2.5',
}: {
  pct: number
  colorClass: string
  height?: string
}) {
  return <FillBar share={clamp100(pct) / 100} className={`w-full ${height}`} barClassName={colorClass} />
}

// ─── Stat chip ────────────────────────────────────────────────────────────────

function StatChip({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="look-stat min-w-[6.5rem] flex-1 rounded-box bg-inset px-3 py-3 text-center">
      <div className="look-stat-value whitespace-nowrap text-ui-lg font-semibold tabular-nums text-ink">{typeof value === 'number' ? <CountTo value={value} /> : value}</div>
      <div className="mt-0.5 break-words text-ui-sm text-ink">{label}</div>
    </div>
  )
}

// ─── Hero section ─────────────────────────────────────────────────────────────

interface HeroProps {
  isSetterLike: boolean
  metrics: LiveMetrics
  goal: UserIncentiveGoal | null
  activeSpiffs: HeatWithProgress[]
  leaderboard: LeaderboardResponse | null
  currentUserId: string
  onOpenLeaderboard: () => void
  /** Owner / admin: they set the goals, so link them there. */
  canSetGoals: boolean
}

function ThisWeekHero({
  isSetterLike,
  metrics,
  goal,
  activeSpiffs,
  leaderboard,
  currentUserId,
  onOpenLeaderboard,
  canSetGoals,
}: HeroProps) {
  const words = useSisuWords()
  // Choose primary metric based on role
  let primaryValue: number
  let primaryLabel: string
  let primaryGoal: number | null

  if (isSetterLike) {
    primaryValue = metrics.inspectionsSet
    primaryLabel = words.inspectionsSet
    primaryGoal = goal?.weekly_inspections_target ?? null
  } else {
    primaryValue = metrics.closedSales
    primaryLabel = 'Closed Sales'
    primaryGoal = goal?.weekly_sales_target ?? null
  }

  const pct = primaryGoal != null && primaryGoal > 0 ? (primaryValue / primaryGoal) * 100 : null

  const earnedFromHeats = cashWonFromHeats(activeSpiffs)

  const roleTab: LeaderboardRoleTab = isSetterLike ? 'setters' : 'closers'
  const roleRows = leaderboard?.[roleTab] ?? []
  const myRankEntry = roleRows.find((entry) => entry.user_id === currentUserId)
  const personAbove =
    myRankEntry != null ? roleRows.find((entry) => entry.rank === myRankEntry.rank - 1) : null
  const gapBehind =
    myRankEntry != null && personAbove != null
      ? personAbove.primary_metric - myRankEntry.primary_metric
      : 0

  const pace = computeOnPaceStatus(metrics, goal)

  return (
    <Card className="p-4 sm:p-6">
      <div className="flex items-center gap-4 sm:gap-6">
        {pct != null ? <GoalRing over share={pct / 100} label={`${Math.round(pct)} percent of the weekly ${primaryLabel.toLowerCase()} goal`} size={132} /> : null}
        <div className="min-w-0">
          <p className="whitespace-nowrap text-ui-value tabular-nums">
            <CountTo value={primaryValue} />
            {primaryGoal != null ? <span className="text-ui-lg font-semibold"> / {primaryGoal}</span> : null}
          </p>
          <p className="text-ui-base font-medium">{primaryLabel}</p>
          {pct == null ? <p className="mt-1 text-ui-sm">{canSetGoals ? <>No goal set. <Link href="/admin/sisu/accountability" className="inline-flex min-h-tap items-center font-semibold underline underline-offset-4">Set your team&apos;s goals</Link></> : 'No goal set. Your manager can set one.'}</p> : null}
          <div className="mt-2 flex flex-wrap gap-2">
            {isSetterLike ? (
              <>
                <OnPaceChip onPace={pace.inspections} label={words.inspections} />
                {goal?.weekly_doors_target != null && <OnPaceChip onPace={pace.doors} label="doors" />}
              </>
            ) : (
              <OnPaceChip onPace={pace.sales} label="sales" />
            )}
          </div>
        </div>
      </div>

      {myRankEntry != null && (
        <button type="button" onClick={onOpenLeaderboard} className="mt-4 flex min-h-tap w-full items-center justify-between gap-3 rounded-box border border-surface-line px-4 py-2 text-left text-ui-base hover:border-accent hover:bg-accent-soft">
          <span className="font-semibold">
            #<CountTo value={myRankEntry.rank} instant /> {words.lane(roleTab)}
            {myRankEntry.rank > 1 && gapBehind > 0 && personAbove != null ? (
              <span className="font-medium">
                {' '}· <CountTo value={gapBehind} instant /> behind {firstNameOnly(personAbove.full_name)}
              </span>
            ) : null}
            {myRankEntry.rank === 1 ? <span className="font-medium"> · Leading the pack</span> : null}
          </span>
          <ChevronRight aria-hidden className="h-5 w-5 shrink-0" />
        </button>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {isSetterLike ? (
          <>
            <StatChip label="Doors Knocked" value={metrics.doorsKnocked} />
            <StatChip label="Closed Sales" value={metrics.closedSales} />
            {goal?.weekly_doors_target != null && <StatChip label="Door goal" value={`${metrics.doorsKnocked}/${goal.weekly_doors_target}`} />}
          </>
        ) : (
          <>
            <StatChip label={words.inspectionsSet} value={metrics.inspectionsSet} />
            <StatChip label="Doors Knocked" value={metrics.doorsKnocked} />
          </>
        )}
      </div>

      {/* A target only (this page has no sold-revenue figure), so it reads as a sentence, never as a number earned. */}
      {!isSetterLike && goal?.weekly_revenue_target != null ? (
        <p className="mt-3 text-ui-base">Revenue goal this week: <span className="font-semibold tabular-nums">${goal.weekly_revenue_target.toLocaleString()}</span></p>
      ) : null}
      {earnedFromHeats > 0 ? (
        <p className="mt-3 text-ui-base">
          <span className="font-semibold tabular-nums"><CountTo value={earnedFromHeats} format="money" /></span> won in heats · pays after approval
        </p>
      ) : null}
    </Card>
  )
}

type SisuSyncProgress = {
  spiff_program_id: string
  current_value: number
  qualified: boolean
  qualified_at: string | null
}

type MainView = 'stats' | 'leaderboard'

/**
 * Dollars won in heats: CASH heats the rep qualified for only (gift cards and recognition are not dollars). A win is
 * waiting for payroll approval, so screens say "won", never "earned" or "paid".
 */
function cashWonFromHeats(heats: HeatWithProgress[]): number {
  return heats
    .filter((h) => h.qualified && h.reward_type === 'cash')
    .reduce((sum, h) => sum + (h.payout_amount ?? h.reward_amount ?? 0), 0)
}
type LeaderboardRoleTab = 'setters' | 'closers'
/** The two lanes, or everyone on one board by points earned. */
type BoardTab = LeaderboardRoleTab | 'points'

type LeaderboardEntry = {
  user_id: string
  full_name: string
  role: string
  primary_metric: number
  doors_knocked: number
  rank: number
  badge_count?: number
  /** Server-computed movement (lib/reporting/rankings.ts): previous rank − rank; null = nothing to compare. */
  rank_change?: number | null
  previous_rank?: number | null
  photo_url?: string | null
}

type LeaderboardResponse = {
  setters: LeaderboardEntry[]
  closers: LeaderboardEntry[]
  /** The points board (metric=points). */
  all?: LeaderboardEntry[]
  asOf?: string
  scope?: LeaderboardScope
  /** 'today' while the period runs, 'last_day' for a past period, null when there is no movement. */
  movementWindow?: 'today' | 'last_day' | null
  endDate?: string
}

/** Leaderboard date filter — same option set + custom-range semantics as the dashboard. */
type LeaderboardFilter = {
  timeFrame: TimeFrame
  customStartDate: string
  customEndDate: string
  /** Team / Region / National; null = the server's default for this person. */
  scope: LeaderboardScope | null
}

const DEFAULT_LEADERBOARD_FILTER: LeaderboardFilter = {
  timeFrame: 'week',
  customStartDate: '',
  customEndDate: '',
  scope: null,
}

const SCOPE_LABELS: Record<LeaderboardScope, string> = { team: 'Team', region: 'Region', national: 'National' }

/** A custom range is only usable once both ends are picked. */
function isFilterReady(filter: LeaderboardFilter) {
  return (
    filter.timeFrame !== 'custom' || (!!filter.customStartDate && !!filter.customEndDate)
  )
}

function leaderboardFilterQuery(filter: LeaderboardFilter) {
  const params = new URLSearchParams({ timeframe: filter.timeFrame })
  if (filter.timeFrame === 'custom') {
    params.set('startDate', filter.customStartDate)
    params.set('endDate', filter.customEndDate)
  }
  if (filter.scope) params.set('scope', filter.scope)
  return params.toString()
}

/** Stable key for per-filter client state (rank-delta history). */
function leaderboardFilterKey(filter: LeaderboardFilter) {
  const period =
    filter.timeFrame === 'custom' ? `custom_${filter.customStartDate}_${filter.customEndDate}` : filter.timeFrame
  return `${period}_${filter.scope ?? 'default'}`
}

function leaderboardPeriodLabel(filter: LeaderboardFilter) {
  if (filter.timeFrame !== 'custom') return TIME_FRAME_PROSE_LABELS[filter.timeFrame]
  return filter.customStartDate && filter.customEndDate
    ? `${filter.customStartDate} – ${filter.customEndDate}`
    : 'custom range'
}

/**
 * Single fetch path for the leaderboard — used by the page-level load and by the
 * filter picker, so there is one place that knows the endpoint and its shape.
 * Resolves to null when the response is missing or malformed.
 */
async function fetchLeaderboard(
  filter: LeaderboardFilter,
  signal?: AbortSignal,
  byPoints = false,
): Promise<LeaderboardResponse | null> {
  const response = await fetch(`/api/sisu/leaderboard?${leaderboardFilterQuery(filter)}${byPoints ? '&metric=points' : ''}`, {
    method: 'POST',
    signal,
  })
  if (!response.ok) return null

  const json: unknown = await response.json()
  if (!isLeaderboardResponse(json)) return null

  return {
    ...json,
    setters: json.setters.map(normalizeLeaderboardEntry),
    closers: json.closers.map(normalizeLeaderboardEntry),
    ...(json.all ? { all: json.all.map(normalizeLeaderboardEntry) } : {}),
  }
}

function isSisuSyncProgress(value: unknown): value is SisuSyncProgress {
  if (!value || typeof value !== 'object') return false

  const row = value as Record<string, unknown>
  return (
    typeof row.spiff_program_id === 'string' &&
    typeof row.current_value === 'number' &&
    typeof row.qualified === 'boolean' &&
    (typeof row.qualified_at === 'string' || row.qualified_at === null)
  )
}

function isLeaderboardEntry(value: unknown): value is LeaderboardEntry {
  if (!value || typeof value !== 'object') return false

  const row = value as Record<string, unknown>
  return (
    typeof row.user_id === 'string' &&
    typeof row.full_name === 'string' &&
    typeof row.role === 'string' &&
    typeof row.primary_metric === 'number' &&
    typeof row.doors_knocked === 'number' &&
    typeof row.rank === 'number' &&
    (row.badge_count === undefined || typeof row.badge_count === 'number')
  )
}

function normalizeLeaderboardEntry(row: LeaderboardEntry): LeaderboardEntry {
  return { ...row, badge_count: row.badge_count ?? 0 }
}

function isLeaderboardResponse(value: unknown): value is LeaderboardResponse {
  if (!value || typeof value !== 'object') return false

  const row = value as Record<string, unknown>
  return (
    Array.isArray(row.setters) &&
    Array.isArray(row.closers) &&
    row.setters.every(isLeaderboardEntry) &&
    row.closers.every(isLeaderboardEntry) &&
    (row.all === undefined || (Array.isArray(row.all) && row.all.every(isLeaderboardEntry)))
  )
}

function privateDisplayName(fullName: string) {
  const parts = fullName.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return 'Unknown'
  if (parts.length === 1) return parts[0]

  const firstName = parts[0]
  const lastInitial = parts[parts.length - 1]?.charAt(0).toUpperCase()
  return lastInitial ? `${firstName} ${lastInitial}.` : firstName
}

function firstNameOnly(fullName: string) {
  return fullName.trim().split(/\s+/).filter(Boolean)[0] ?? 'Unknown'
}

/** How far along the viewer is, for the badges the app can count; null for the rest. */
function badgeProgress(badge: BadgeWithEarned, metrics: LiveMetrics, words: SisuWords): string | null {
  if (badge.earned) return null
  const n = Number(badge.criteria_value ?? 0)
  if (badge.criteria_type === 'first_inspection_set') return `You: ${Math.min(metrics.inspectionsSet, 1)} of 1`
  if (badge.criteria_type === 'first_closed_sale') return `You: ${Math.min(metrics.closedSales, 1)} of 1`
  if (n <= 0) return null
  switch (badge.criteria_type) {
    case 'doors_knocked_milestone':
      return `You: ${metrics.doorsKnockedForBadge} of ${n} doors (your better week of this one and last)`
    case 'closed_sales_milestone':
      return `You: ${metrics.closedSalesMonth} of ${n} sales (your better month of this one and last)`
    case 'inspections_set_milestone':
      return `You: ${metrics.inspectionsSet} of ${n} ${words.inspections} this week`
    default:
      return null
  }
}

// ─── SPIFF card ───────────────────────────────────────────────────────────────

function SpiffCard({
  spiff,
  isSyncing,
  isQualificationFlashing,
}: {
  spiff: HeatWithProgress
  isSyncing: boolean
  isQualificationFlashing: boolean
}) {
  const pct =
    spiff.threshold > 0 ? (spiff.currentValue / Number(spiff.threshold)) * 100 : 0
  const payrollOff = !useOrgFeatures().payroll
  const reward = payrollOff && spiff.reward_type === 'cash' ? CASH_ASK_OFFICE : formatReward(spiff)

  const [countdownLabel, setCountdownLabel] = useState(() => timeRemainingLabel(spiff.ends_at))

  const msRemaining = new Date(spiff.ends_at).getTime() - Date.now()
  const isLastChance = !spiff.qualified && msRemaining > 0 && msRemaining < 4 * 60 * 60 * 1000
  const isHurry = !spiff.qualified && msRemaining >= 4 * 60 * 60 * 1000 && msRemaining < 24 * 60 * 60 * 1000
  const isUrgent = isLastChance || isHurry

  useEffect(() => {
    const update = () => setCountdownLabel(timeRemainingLabel(spiff.ends_at))
    const interval = setInterval(update, 60_000)
    return () => clearInterval(interval)
  }, [spiff.ends_at])

  const urgencyBorderClass = spiff.qualified
    ? ''
    : isLastChance
    ? 'border-red-500 animate-pulse shadow-[0_0_24px_rgba(239,68,68,0.35)]'
    : isHurry
    ? 'border-amber-500 shadow-[0_0_16px_rgba(245,158,11,0.2)]'
    : 'border-gray-300'

  return (
    <div
      className={`${spiff.qualified || urgencyBorderClass !== 'border-gray-300' ? '' : 'look-card '}relative w-full rounded-2xl border p-5 flex flex-col gap-3 transition-all ${
        spiff.qualified
          ? 'border-emerald-600 bg-gradient-to-br from-emerald-50 to-white shadow-[0_0_20px_rgba(16,185,129,0.15)]'
          : `${urgencyBorderClass} bg-white`
      } ${isQualificationFlashing ? 'ring-2 ring-emerald-400' : 'ring-0 ring-transparent'}`}
    >
      {/* Urgency badge */}
      {isLastChance && (
        <div className="absolute top-3 left-3 rounded-full bg-red-600 px-2.5 py-0.5 text-ui-sm font-semibold text-white">
          Last chance
        </div>
      )}
      {isHurry && (
        <div className="absolute top-3 left-3 rounded-full bg-amber-500 px-2.5 py-0.5 text-ui-sm font-semibold text-gray-900">
          Ends soon
        </div>
      )}

      {/* Qualified badge */}
      {spiff.qualified && (
        <div className="absolute top-4 right-4 flex items-center justify-center w-8 h-8 rounded-full bg-emerald-600 shadow-lg">
          <svg className="w-4 h-4 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
          </svg>
        </div>
      )}

      {/* Header */}
      <div className={`flex items-start justify-between gap-2 pr-0 ${isUrgent ? 'pt-5' : ''}`}>
        <h3 className="font-bold text-ink text-base leading-tight">{spiff.name}</h3>
        <span className="shrink-0 text-xl font-black text-ink">{reward}</span>
      </div>
      <div>
        {spiff.description && (
          <p className="mt-1 line-clamp-2 text-sm text-ink">{spiff.description}</p>
        )}
      </div>

      {/* Metric + threshold */}
      <div className="text-sm text-ink">
        <span className="font-medium text-ink">{heatMetricLabel(spiff.trigger_metric)}</span>
        {': '}
        <span className="font-bold text-ink">{spiff.threshold.toLocaleString()}</span>
        {' target'}
      </div>

      {/* Progress */}
      <div>
        <div className="mb-1.5 flex items-baseline justify-between text-sm tabular-nums text-ink">
          <span>
            <CountTo value={spiff.currentValue} /> / {Number(spiff.threshold).toLocaleString()}
          </span>
          <span className={pct >= 100 ? 'text-emerald-700 font-semibold' : ''}><CountTo value={Math.round(pct)} format="percent" /></span>
        </div>
        <div className="relative">
          <ProgressBar pct={pct} colorClass={pct >= 100 ? 'bg-emerald-500' : 'bg-theme-accent-fill'} />
          {isSyncing && (
            <span className="absolute right-1 top-1/2 h-1.5 w-1.5 -translate-y-1/2 rounded-full bg-emerald-600 animate-pulse shadow-[0_0_8px_rgba(110,231,183,0.9)]" />
          )}
        </div>
      </div>

      {/* Footer row */}
      <div className="flex flex-col items-end gap-1 mt-auto pt-1">
        {spiff.qualified && spiff.payout_amount != null && spiff.payout_amount > 0 && (
          <p className="text-right text-sm font-semibold text-emerald-800">
            {payrollOff && spiff.reward_type === 'cash' ? CASH_ASK_OFFICE : formatPayoutOnPayroll(spiff.payout_amount, spiff.payroll_pay_date ?? null)}
          </p>
        )}
        <span className={`flex items-center gap-1 text-sm font-medium ${
          isUrgent ? 'text-red-700' : 'text-ink'
        }`}>
          {isUrgent && <span className="w-1.5 h-1.5 rounded-full bg-red-600 animate-pulse inline-block" />}
          {countdownLabel === 'Ended' ? 'Ended, counting' : countdownLabel}
        </span>
      </div>
    </div>
  )
}

function SpiffsSection({
  spiffs,
  syncing,
  flashingSpiffIds,
}: {
  spiffs: HeatWithProgress[]
  syncing: boolean
  flashingSpiffIds: Set<string>
}) {
  // A heat whose time is up can still be on screen until it is counted: it is not "active".
  const running = spiffs.filter((s) => new Date(s.ends_at).getTime() > Date.now()).length
  return (
    <section>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-ui-lg font-semibold">{spiffs.length === 0 ? 'Active heats' : running > 0 ? `Active heats (${running})` : 'Heats being counted'}</h2>
        {syncing ? <span className="text-ui-sm">Syncing…</span> : null}
      </div>
      {spiffs.length === 0 ? (
        <Card className="p-4 text-ui-base">No active heats right now. A heat is a goal with a deadline: hit the number in time and you win the reward.</Card>
      ) : (
        <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(16rem,100%),1fr))]">
          {spiffs.map((s) => (
            <SpiffCard key={s.id} spiff={s} isSyncing={syncing} isQualificationFlashing={flashingSpiffIds.has(s.id)} />
          ))}
        </div>
      )}
    </section>
  )
}

// ─── Badge grid ───────────────────────────────────────────────────────────────

function BadgeIcon({
  badge,
  size,
  dimmed,
}: {
  badge: BadgeWithEarned
  size: 'sm' | 'lg'
  dimmed?: boolean
}) {
  const emoji = badgeEmoji(badge.icon_key)
  const dim = size === 'lg' ? 'w-14 h-14 text-3xl' : 'w-12 h-12 text-2xl'

  if (badge.image_url) {
    return (
      <span
        className={`${dim} block rounded-full overflow-hidden flex-shrink-0 ${dimmed ? 'grayscale opacity-80' : ''}`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={badge.image_url}
          alt={badge.name}
          className="h-full w-full object-cover object-center"
        />
      </span>
    )
  }

  return (
    <span
      className={`${dim} rounded-full flex items-center justify-center shadow-inner ${dimmed ? 'grayscale opacity-80 bg-gray-200' : ''}`}
      style={dimmed ? undefined : { backgroundColor: `${badge.color_hex}33`, outline: `2px solid ${badge.color_hex}55` }}
    >
      {emoji}
    </span>
  )
}

function BadgeItem({ badge, metrics }: { badge: BadgeWithEarned; metrics: LiveMetrics }) {
  const words = useSisuWords()

  return (
    <BadgeBox badge={badge} whose="you" progress={badgeProgress(badge, metrics, words)} className="rounded-2xl border border-dashed border-gray-400 bg-white p-3 flex flex-col items-center gap-2 text-center">
      <span className="relative block">
        <BadgeIcon badge={badge} size="sm" dimmed />
        <span className="absolute inset-0 flex items-center justify-center text-sm">🔒</span>
      </span>
      <span className="w-full text-sm font-medium text-gray-700 leading-tight break-words hyphens-auto line-clamp-3">{badge.name}</span>
      <span className="text-sm text-gray-600 leading-tight break-words line-clamp-3">{badgeCriteriaHint(badge, words)}</span>
    </BadgeBox>
  )
}

function BadgesSection({
  badges,
  metrics,
}: {
  badges: BadgeWithEarned[]
  metrics: LiveMetrics
}) {
  const earned = badges.filter((b) => b.earned)
  const locked = badges.filter((b) => !b.earned)

  if (badges.length === 0) return null

  return (
    <section>
      <h2 className="mb-3 text-ui-lg font-semibold">Trophy case{earned.length > 0 ? ` (${earned.length} earned)` : ''}</h2>

      {earned.length === 0 ? (
        <p className="mb-3 text-ui-base">Hit your first milestone to earn a badge.</p>
      ) : (
        <div className="grid grid-cols-2 gap-3 mb-4">
          {earned.map((b) => (
            <EarnedTrophyBadge key={b.id} badge={b} whose="you" />
          ))}
        </div>
      )}

      {locked.length > 0 && (
        <div className="mt-2">
          <p className="mb-2 text-ui-base font-medium">
            Up for grabs · {locked.length}
          </p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {locked.map((b) => (
              <BadgeItem key={b.id} badge={b} metrics={metrics} />
            ))}
          </div>
        </div>
      )}

    </section>
  )
}

function LeaderboardSkeleton() {
  return (
    <div className="space-y-2">
      {[0, 1, 2].map((row) => (
        <div key={row} className="rounded-2xl border border-surface-line bg-white p-4 animate-pulse">
          <div className="flex items-center gap-3">
            <div className="h-8 w-8 rounded-full bg-gray-200" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="h-3 w-28 rounded bg-gray-200" />
              <div className="h-2 w-full rounded bg-gray-200" />
            </div>
            <div className="h-7 w-12 rounded bg-gray-200" />
          </div>
        </div>
      ))}
    </div>
  )
}

function LeaderboardRow({
  entry,
  maxPrimaryMetric,
  isCurrentUser,
  primaryLabel,
  gapToNext,
  isHustleAward,
  onTap,
  rankKey,
  showFaces,
  showDoors,
}: {
  /** Not on the points board: its number is points. */
  showDoors: boolean
  /** Somebody on this board has a photo: everyone gets a circle (photo or initials), so the names line up. */
  showFaces: boolean
  /** The row's id for the rank slide (useRankSlide). */
  rankKey: string
  entry: LeaderboardEntry
  maxPrimaryMetric: number
  isCurrentUser: boolean
  primaryLabel: string
  gapToNext: number
  isHustleAward: boolean
  onTap: () => void
}) {
  const barPct = maxPrimaryMetric > 0 ? (entry.primary_metric / maxPrimaryMetric) * 100 : 0
  const bubbleClass = rankBubbleClass(entry, isCurrentUser)
  const badgeCount = entry.badge_count ?? 0
  // Beside a face there is no room next to the name on a phone, so it sits under the bar.
  const gapLine = entry.rank > 1 && gapToNext > 0 && (
    <p className={`${showFaces ? 'mt-1.5' : 'mt-0.5'} text-sm tabular-nums text-ink`}>
      <CountTo value={gapToNext} instant /> behind #{entry.rank - 1}
    </p>
  )

  return (
    <button
      type="button"
      data-rank-key={rankKey}
      onClick={onTap}
      className={`${isCurrentUser ? '' : 'look-card '}group w-full rounded-2xl border p-4 text-left transition hover:border-gray-500 ${
        isCurrentUser
          ? 'border-brand-600 bg-brand-50'
          : 'border-surface-line bg-white'
      }`}
    >
      <div className="flex items-center gap-3">
        <div
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-black ${bubbleClass}`}
        >
          #{entry.rank}
        </div>
        {showFaces ? <Avatar name={entry.full_name} online={false} size="md" photo={entry.photo_url} /> : null}
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 min-w-0">
              <p className={`${isCurrentUser ? 'break-words' : 'truncate'} text-base font-bold text-ink`}>
                {privateDisplayName(entry.full_name)}
              </p>
              {isHustleAward && (
                <span className="ml-2 inline-flex shrink-0 items-center gap-1 rounded-full bg-orange-100 px-2 py-0.5 text-sm font-medium text-orange-800">
                  <Flame aria-hidden className="h-3.5 w-3.5" />Hustle
                </span>
              )}
            </div>
            <div className="shrink-0 text-right">
              <p className="text-base font-black text-ink tabular-nums"><CountTo value={entry.primary_metric} /></p>
              <p className="text-sm capitalize text-ink">{primaryLabel}</p>
              {!showFaces && gapLine}
            </div>
          </div>
          <FillBar share={clamp100(barPct) / 100} className="mt-2 h-1.5" barClassName="bg-theme-accent-fill" />
          {showFaces && gapLine}
          {showDoors && <p className="mt-1.5 text-sm tabular-nums text-ink">
            <CountTo value={entry.doors_knocked} /> doors knocked
          </p>}
          {badgeCount > 0 && (
            <span className="mt-0.5 inline-flex items-center gap-1 text-sm font-semibold text-ink">
              <Medal aria-hidden className="h-4 w-4" />{badgeCount} {badgeCount === 1 ? 'badge' : 'badges'}
            </span>
          )}
        </div>
        <span className="shrink-0 text-sm text-ink max-sm:opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
          →
        </span>
      </div>
    </button>
  )
}

type LeaderboardViewTab = 'rankings' | 'movers'

function LeaderboardMoverRow({
  entry,
  delta,
  primaryLabel,
  isCurrentUser,
  windowLabel,
}: {
  entry: LeaderboardEntry
  delta: number
  primaryLabel: string
  isCurrentUser: boolean
  windowLabel: string
}) {
  const deltaLabel =
    delta > 0 ? `↑${delta} ${windowLabel}` : delta < 0 ? `↓${Math.abs(delta)} ${windowLabel}` : '— steady'

  const deltaClass =
    delta > 0
      ? 'text-emerald-700'
      : delta < 0
      ? 'text-red-700'
      : 'text-ink'

  return (
    <div
      className={`${isCurrentUser ? '' : 'look-card '}rounded-2xl border p-4 ${
        isCurrentUser
          ? 'border-brand-600 bg-brand-50'
          : 'border-surface-line bg-white'
      }`}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-bold text-ink">
            {privateDisplayName(entry.full_name)}
          </p>
          <p className="mt-0.5 text-sm tabular-nums text-ink">
            <CountTo value={entry.primary_metric} /> {primaryLabel}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className={`text-lg font-black ${deltaClass}`}>{deltaLabel}</p>
          <p className="mt-0.5 text-sm text-ink">
            now #{entry.rank}
          </p>
        </div>
      </div>
    </div>
  )
}

function LeaderboardFilterControls({
  filter,
  onChange,
}: {
  filter: LeaderboardFilter
  onChange: (next: LeaderboardFilter) => void
}) {
  // Mirrors the dashboard's picker (select + two date inputs) in the light theme (dark text on white; a global `select` rule forces dark text, so a dark fill made the box look empty).
  const controlClass =
    'min-h-tap rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-base font-semibold text-ink sm:text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500'

  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        value={filter.timeFrame}
        onChange={(e) => onChange({ ...filter, timeFrame: e.target.value as TimeFrame })}
        aria-label="Leaderboard time period"
        className={controlClass}
      >
        {TIME_FRAMES.map((tf) => (
          <option key={tf} value={tf}>
            {TIME_FRAME_SELECT_LABELS[tf]}
          </option>
        ))}
      </select>

      {filter.timeFrame === 'custom' && (
        <div className="flex w-full min-w-0 flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
          <input
            type="date"
            value={filter.customStartDate}
            max={filter.customEndDate || undefined}
            onChange={(e) => onChange({ ...filter, customStartDate: e.target.value })}
            aria-label="Custom range start date"
            className={`${controlClass} w-full min-w-0 sm:w-auto`}
          />
          <span className="text-ui-sm font-semibold text-ink">to</span>
          <input
            type="date"
            value={filter.customEndDate}
            min={filter.customStartDate || undefined}
            onChange={(e) => onChange({ ...filter, customEndDate: e.target.value })}
            aria-label="Custom range end date"
            className={`${controlClass} w-full min-w-0 sm:w-auto`}
          />
        </div>
      )}
    </div>
  )
}

/** Exported for __tests__/sisu-leaderboard-filters.test.tsx. */
export function LeaderboardSection({
  leaderboard,
  loading,
  error,
  activeRoleTab,
  setActiveRoleTab,
  currentUserId,
  leaderboardAsOf,
  showPoints = true,
}: {
  showPoints?: boolean
  /** Default ("this week") leaderboard loaded by the page — reused so the default view costs no extra fetch. */
  leaderboard: LeaderboardResponse | null
  loading: boolean
  error: boolean
  activeRoleTab: BoardTab
  setActiveRoleTab: (tab: BoardTab) => void
  currentUserId: string
  leaderboardAsOf: Date | null
}) {
  const words = useSisuWords()
  const [viewTab, setViewTab] = useState<LeaderboardViewTab>('rankings')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [showFullList, setShowFullList] = useState(false)
  const [profileEntry, setProfileEntry] = useState<LeaderboardEntry | null>(null)
  const [filter, setFilter] = useState<LeaderboardFilter>(DEFAULT_LEADERBOARD_FILTER)
  const [filtered, setFiltered] = useState<{
    /** The question this answers: an answer to another one is never drawn. */
    key: string
    data: LeaderboardResponse | null
    asOf: Date | null
    loading: boolean
    error: boolean
  } | null>(null)

  const byPoints = activeRoleTab === 'points'
  const isDefaultFilter =
    !byPoints && filter.timeFrame === DEFAULT_LEADERBOARD_FILTER.timeFrame && filter.scope === DEFAULT_LEADERBOARD_FILTER.scope
  const filterKey = leaderboardFilterKey(filter)
  const askKey = byPoints ? `points:${filterKey}` : filterKey
  const periodLabel = leaderboardPeriodLabel(filter)
  // How many choices differ from the first look, so a closed Filter button says it is on.
  const changed = (filter.timeFrame !== 'week' ? 1 : 0) + (filter.scope ? 1 : 0) + (viewTab !== 'rankings' ? 1 : 0)

  useEffect(() => {
    // The default filter reuses the page's already-loaded "this week" data.
    if (isDefaultFilter) {
      setFiltered(null)
      return
    }
    // A half-filled custom range isn't a query yet — keep showing the last result.
    if (!isFilterReady(filter)) return

    const controller = new AbortController()
    setFiltered((current) => ({
      key: askKey,
      data: current?.data ?? null,
      asOf: current?.asOf ?? null,
      loading: true,
      error: false,
    }))

    fetchLeaderboard(filter, controller.signal, byPoints)
      .then((data) => {
        if (controller.signal.aborted) return
        setFiltered({
          key: askKey,
          data,
          asOf: data?.asOf ? new Date(data.asOf) : new Date(),
          loading: false,
          error: data === null,
        })
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setFiltered({ key: askKey, data: null, asOf: null, loading: false, error: true })
      })

    return () => controller.abort()
    // askKey collapses the filter fields and the points choice into one dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askKey, isDefaultFilter])

  const activeData = isDefaultFilter ? leaderboard : filtered?.data ?? null
  const activeLoading = isDefaultFilter ? loading : filtered?.key === askKey ? filtered.loading : true
  const activeError = isDefaultFilter ? error : filtered?.error ?? false
  const activeAsOf = isDefaultFilter ? leaderboardAsOf : filtered?.asOf ?? null

  // Memoized: `rows` feeds a useEffect dependency array below that calls setRankDeltas.
  // A plain `activeData?.[activeRoleTab] ?? []` still evaluates to the same VALUES each
  // render, but `?? []` allocates a new array reference whenever activeData is null —
  // and even a real hit is a fresh reference-equal-only-by-luck object read. React's
  // dependency check is reference equality, so an unmemoized `rows` looks "changed"
  // every render, re-running the effect, calling setRankDeltas, forcing a re-render,
  // recomputing a new `rows` again — an infinite render loop (confirmed via a real
  // jest run: React's "Maximum update depth exceeded" warning, then a heap OOM crash).
  const rows = useMemo(() => (activeRoleTab === 'points' ? activeData?.all : activeData?.[activeRoleTab]) ?? [], [activeData, activeRoleTab])
  const currentUserEntry = rows.find((entry) => entry.user_id === currentUserId)
  const neighborhoodRows =
    currentUserEntry != null && !showFullList
      ? rows.filter(
          (entry) =>
            entry.rank >= currentUserEntry.rank - 3 && entry.rank <= currentUserEntry.rank + 3,
        )
      : rows

  const boardKey = `${activeRoleTab}:${filterKey}`
  const maxPrimaryMetric = Math.max(0, ...rows.map((entry) => entry.primary_metric))
  const hasActivity = rows.some(
    (entry) => entry.primary_metric > 0 || (!byPoints && entry.doors_knocked > 0),
  )
  const showFaces = rows.some((entry) => !!entry.photo_url)
  const primaryLabel = byPoints ? 'points' : activeRoleTab === 'setters' ? 'set' : 'sales'

  useEffect(() => {
    setShowFullList(false)
  }, [activeRoleTab, viewTab, filterKey])

  // Rank slide: the rankings glide from the order this person last saw on this board; a first look slides from the server's
  // `previous_rank` (rank before the movement window, lib/reporting/rankings.ts). Only the rows drawn take part (the neighborhood).
  const listRef = useRef<HTMLElement | null>(null)
  const shownRows = viewTab === 'rankings' && !activeLoading && !activeError && hasActivity ? neighborhoodRows : []
  const startOrder = previousRankOrder(shownRows.map((e) => ({ id: e.user_id, previous_rank: e.previous_rank })))
  useRankSlide(listRef, `${boardKey}|${shownRows.map((e) => e.user_id).join(',')}`, `${currentUserId}:sisu:${boardKey}:order`, startOrder ? [startOrder] : null)

  // Hustle award: rep with most doors knocked who isn't already #1
  const hustleUserId: string | null = (() => {
    if (rows.length === 0 || byPoints) return null
    const sorted = [...rows].sort((a, b) => b.doors_knocked - a.doors_knocked)
    const top = sorted[0]
    if (!top || top.rank === 1) return null
    return top.user_id
  })()

  // Top Movers: the server's rank now vs the rank at the start of the period's last day (today while it runs).
  const movementWindow = activeData?.movementWindow ?? null
  const moverWindowLabel = movementWindow === 'last_day' ? 'last day' : 'today'
  const moverRows = [...rows]
    .map((entry) => ({
      entry,
      delta: entry.rank_change ?? 0,
    }))
    .sort((a, b) => b.delta - a.delta || a.entry.rank - b.entry.rank)

  const hasMoverData = moverRows.some((row) => row.delta !== 0)
  const activeScope: LeaderboardScope | null = filter.scope ?? activeData?.scope ?? null
  // A period that has ended can't be "first" any more.
  const periodEnded = activeData?.endDate ? Date.parse(activeData.endDate) <= Date.now() : false

  return (
    <section ref={listRef} className="max-w-[56rem] space-y-4">
      <h2 className="sr-only">Rankings</h2>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented label="Leaderboard group" value={activeRoleTab} items={[...(['setters', 'closers'] as const).map((tab) => ({ value: tab as BoardTab, label: words.lane(tab) })), ...(showPoints ? [{ value: 'points' as BoardTab, label: 'Points' }] : [])]} onChange={setActiveRoleTab} />
        <Button type="button" variant="secondary" aria-expanded={filtersOpen} aria-controls="sisu-board-filters" onClick={() => setFiltersOpen((v) => !v)}>
          <SlidersHorizontal aria-hidden className="h-4 w-4" />{changed > 0 ? `Filter (${changed})` : 'Filter'}
        </Button>
      </div>
      {/* What is showing, so a closed Filter never hides why the list looks the way it does. */}
      <p className="text-ui-sm font-medium">
        <span className="capitalize">{periodLabel}</span>
        {activeScope ? ` · ${SCOPE_LABELS[activeScope]}` : ''}
        {viewTab === 'movers' ? ' · Top Movers' : ''}
        {activeAsOf != null && !activeLoading ? ` · Updated ${formatDataRecency(activeAsOf)}` : ''}
      </p>
      {byPoints && <p className="text-ui-sm text-ink">Points earned in this period. Spending them never moves you down. Points for work are added about {POINTS_WAIT_DAYS} days after the day worked.</p>}
      {filtersOpen && (
        <Card id="sisu-board-filters" className="flex flex-col items-start gap-3 p-3 sm:flex-row sm:flex-wrap sm:items-center">
          <Segmented label="Leaderboard scope" value={(activeScope ?? '') as LeaderboardScope} items={LEADERBOARD_SCOPES.map((scope) => ({ value: scope, label: SCOPE_LABELS[scope] }))} onChange={(scope) => setFilter({ ...filter, scope })} />
          <LeaderboardFilterControls
            filter={filter}
            onChange={(next) => {
              setFilter(next)
              // On a phone the panel folds once a period is picked, so the list it changed is on screen.
              if (next.timeFrame !== filter.timeFrame && next.timeFrame !== 'custom' && window.matchMedia?.('(max-width: 639px)').matches) setFiltersOpen(false)
            }}
          />
          <Segmented label="Show" value={viewTab} items={[{ value: 'rankings', label: 'Rankings' }, { value: 'movers', label: 'Top Movers' }]} onChange={setViewTab} />
        </Card>
      )}

      {!isFilterReady(filter) ? (
        <div className="rounded-2xl border border-dashed border-gray-300 bg-surface-subtle p-6 text-center text-sm font-semibold text-gray-700">
          Pick a start and end date to see that range.
        </div>
      ) : activeLoading ? (
        <LeaderboardSkeleton />
      ) : activeError ? (
        <div className="rounded-2xl border border-surface-line bg-white p-6 text-center text-sm font-semibold text-gray-700">
          Leaderboard unavailable
        </div>
      ) : rows.length === 0 || !hasActivity ? (
        <div className="rounded-2xl border border-dashed border-gray-300 bg-surface-subtle p-6 text-center text-sm font-semibold text-gray-700">
          {byPoints ? `No points earned for ${periodLabel}${periodEnded ? '' : ' yet'}.` : periodEnded ? `No activity for ${periodLabel}.` : `No activity for ${periodLabel} yet. Be the first.`}
        </div>
      ) : viewTab === 'movers' ? (
        <div className="space-y-2">
          {!hasMoverData && (
            <p className="pb-1 text-center text-sm text-ink">
              {movementWindow === null ? 'Movement shows on periods longer than a day.' : `No rank changes ${moverWindowLabel} yet.`}
            </p>
          )}
          {moverRows.map(({ entry, delta }) => (
            <LeaderboardMoverRow
              key={entry.user_id}
              entry={entry}
              delta={delta}
              primaryLabel={primaryLabel}
              isCurrentUser={entry.user_id === currentUserId}
              windowLabel={moverWindowLabel}
            />
          ))}
        </div>
      ) : (
        <>
          <div className="space-y-2">
            {neighborhoodRows.map((entry) => {
              const aboveEntry = rows.find((r) => r.rank === entry.rank - 1)
              const gapToNext = aboveEntry ? aboveEntry.primary_metric - entry.primary_metric : 0
              return (
                <LeaderboardRow
                  key={entry.user_id}
                  rankKey={entry.user_id}
                  showFaces={showFaces}
                  showDoors={!byPoints}
                  entry={entry}
                  maxPrimaryMetric={maxPrimaryMetric}
                  isCurrentUser={entry.user_id === currentUserId}
                  primaryLabel={primaryLabel}
                  gapToNext={gapToNext}
                  isHustleAward={entry.user_id === hustleUserId}
                  onTap={() => setProfileEntry(entry)}
                />
              )
            })}
          </div>

          {currentUserEntry != null && rows.length > neighborhoodRows.length && (
            <button
              type="button"
              onClick={() => setShowFullList((current) => !current)}
              className="w-full rounded-xl border border-gray-300 bg-white py-3 text-sm font-semibold text-brand-700 transition hover:border-brand-700 hover:text-ink"
            >
              {showFullList
                ? 'Show my neighborhood'
                : `View full leaderboard (${rows.length} reps)`}
            </button>
          )}
        </>
      )}

      {profileEntry != null && (
        <RepProfileModal
          entry={profileEntry}
          byPoints={byPoints}
          onClose={() => setProfileEntry(null)}
        />
      )}
    </section>
  )
}

// ─── Status bar ───────────────────────────────────────────────────────────────

// ─── Qualification toast ──────────────────────────────────────────────────────

function QualificationToast({ heat, onDismiss }: { heat: HeatWithProgress; onDismiss: () => void }) {
  const payrollOff = !useOrgFeatures().payroll
  useEffect(() => {
    const t = setTimeout(onDismiss, 5000)
    return () => clearTimeout(t)
  }, [onDismiss])

  return (
    <div className="fixed bottom-0 left-0 right-0 z-50 p-4 translate-y-0 transition-transform">
      <div className="max-w-lg mx-auto rounded-2xl bg-emerald-50 border border-emerald-600 p-5 shadow-md">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-2xl mb-1">🎉</p>
            <p className="font-black text-ink text-lg">You hit it.</p>
            <p className="text-emerald-800 text-sm mt-1">
              You qualified for <strong>{heat.name}</strong>.{' '}
              {heat.reward_type === 'cash' && payrollOff ? `${CASH_ASK_OFFICE}.` : heat.reward_type === 'cash' ? `${formatReward(heat)} pending payroll approval.` : `${formatReward(heat)}.`}
            </p>
          </div>
          <button onClick={onDismiss} className="text-emerald-800 hover:text-ink text-xl leading-none mt-0.5">×</button>
        </div>
      </div>
    </div>
  )
}

// ─── Page root ────────────────────────────────────────────────────────────────

interface IncentivesClientProps {
  profile: User
  liveMetrics: LiveMetrics
  goal: UserIncentiveGoal | null
  activeSpiffs: HeatWithProgress[]
  earnedBadges: BadgeWithEarned[]
  isSetterLike: boolean
  /** The company's industry profile, resolved on the server (first paint in its own words). Left out = roofing until loaded. */
  orgProfile?: ClientOrgProfile | null
  /** Contests / Prize store buttons for the header, when this person has them. */
  links?: ReactNode
  /** The "How you earn points" box (My Sisu). */
  points?: ReactNode
  /** Your own photo; null = photos are not set up yet, so there is no control for it. */
  photo?: { url: string | null } | null
  /** false = this company does not use points: no Points tab (`pointsInUse`, decided on the server). */
  showPoints?: boolean
}

export default function IncentivesClient({
  profile,
  liveMetrics,
  goal,
  activeSpiffs: initialActiveSpiffs,
  earnedBadges,
  isSetterLike,
  orgProfile,
  links,
  points,
  photo,
  showPoints = true,
}: IncentivesClientProps) {
  const companyProfile = useOrgProfile(orgProfile)
  const [activeSpiffs, setActiveSpiffs] = useState(initialActiveSpiffs)
  const [syncingHeats, setSyncingHeats] = useState(false)
  const [leaderboardAsOf, setLeaderboardAsOf] = useState<Date | null>(null)
  const [flashingSpiffIds, setFlashingSpiffIds] = useState<Set<string>>(() => new Set())
  const [toastHeat, setToastHeat] = useState<HeatWithProgress | null>(null)
  const [mainView, setMainView] = useState<MainView>('stats')
  const isManager = [
    'manager', 'sales_manager', 'setter_manager', 'regional_manager',
    'regional_setter_manager', 'admin', 'owner', 'operations',
  ].includes(profile.role ?? '')
  const [leaderboardRoleTab, setLeaderboardRoleTab] = useState<BoardTab>(
    isSetterLike ? 'setters' : isManager ? 'setters' : 'closers',
  )
  const [leaderboard, setLeaderboard] = useState<LeaderboardResponse | null>(null)
  const [leaderboardLoading, setLeaderboardLoading] = useState(true)
  const [leaderboardError, setLeaderboardError] = useState(false)
  const initialActiveSpiffsRef = useRef(initialActiveSpiffs)
  const profileIdRef = useRef(profile.id)
  useEffect(() => {
    let cancelled = false

    async function syncSisuProgress() {
      setSyncingHeats(true)

      try {
        const response = await fetch('/api/sisu/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId: profileIdRef.current }),
        })

        if (!response.ok) return

        const json: unknown = await response.json()
        if (!Array.isArray(json)) return

        const progressRows = json.filter(isSisuSyncProgress)
        if (progressRows.length === 0) return

        const progressBySpiffId = new Map(
          progressRows.map((row) => [row.spiff_program_id, row]),
        )
        const newlyQualifiedIds = new Set(
          initialActiveSpiffsRef.current
            .filter((spiff) => !spiff.qualified && progressBySpiffId.get(spiff.id)?.qualified)
            .map((spiff) => spiff.id),
        )

        setActiveSpiffs((currentSpiffs) => {
          const merged = currentSpiffs.map((spiff) => {
            const progress = progressBySpiffId.get(spiff.id)
            if (!progress) return spiff
            return {
              ...spiff,
              currentValue: progress.current_value,
              qualified: progress.qualified,
            }
          })

          if (newlyQualifiedIds.size > 0 && !cancelled) {
            const updated = progressRows.filter(r => newlyQualifiedIds.has(r.spiff_program_id))
            const firstNewlyQualified = updated.find(r => newlyQualifiedIds.has(r.spiff_program_id))
            const matchingHeat = merged.find(s => s.id === firstNewlyQualified?.spiff_program_id)
            if (matchingHeat) setToastHeat(matchingHeat)
          }

          return merged
        })

        if (newlyQualifiedIds.size > 0 && !cancelled) {
          setFlashingSpiffIds(newlyQualifiedIds)
          window.setTimeout(() => {
            if (!cancelled) setFlashingSpiffIds(new Set())
          }, 2000)
        }
      } catch {
        // Keep the server-rendered progress if the live sync fails.
      } finally {
        if (!cancelled) setSyncingHeats(false)
      }
    }

    async function loadLeaderboard() {
      setLeaderboardLoading(true)
      setLeaderboardError(false)

      try {
        // Default ("this week") view — LeaderboardSection reuses this and only
        // refetches when the rep picks a different period.
        const data = await fetchLeaderboard(DEFAULT_LEADERBOARD_FILTER)

        if (data === null) {
          if (!cancelled) setLeaderboardError(true)
          return
        }

        if (!cancelled) {
          setLeaderboard(data)
          setLeaderboardAsOf(data.asOf ? new Date(data.asOf) : new Date())
        }
      } catch {
        if (!cancelled) setLeaderboardError(true)
      } finally {
        if (!cancelled) setLeaderboardLoading(false)
      }
    }

    syncSisuProgress()
    loadLeaderboard()

    return () => {
      cancelled = true
    }
  }, [])

  return (
    <SisuProfileContext.Provider value={companyProfile}>
    <PageShell nav={false}>
      <PageHeader
        title={mainView === 'stats' ? 'This week' : 'Leaderboard'}
        mark={<>
          <img src="/brand/sisu-logo-dark.svg" alt="Sisu" width={116} height={60} className="sisu-mark-on-light h-7 w-auto" />
          <img src="/brand/sisu-logo.svg" alt="Sisu" width={116} height={60} className="sisu-mark-on-dark h-7 w-auto" />
        </>}
        actions={<><Segmented label="View" value={mainView} items={[{ value: 'stats', label: 'My Sisu' }, { value: 'leaderboard', label: 'Leaderboard' }]} onChange={setMainView} />{links}</>}
        className="pb-0"
      />

      {mainView === 'stats' ? (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
          <ThisWeekHero
            isSetterLike={isSetterLike}
            metrics={liveMetrics}
            goal={goal}
            activeSpiffs={activeSpiffs}
            leaderboard={leaderboard}
            currentUserId={profile.id}
            onOpenLeaderboard={() => setMainView('leaderboard')}
            canSetGoals={isContestAdmin(profile)}
          />
          <div className="flex min-w-0 flex-col gap-4">
            {photo ? (
              <Card className="p-4">
                <PhotoField layout="thumb" heic endpoint="/api/sisu/people/me/photo" name={profile.full_name || 'me'} imageUrl={photo.url} canEdit picture={(url) => <Avatar name={profile.full_name || 'You'} online={false} size="xl" photo={url} />} />
                <p className="mt-2 text-ui-sm text-ink">Your photo shows on the leaderboard and in contests. Only people at your company can see it.</p>
              </Card>
            ) : null}
            {points}
            <SpiffsSection spiffs={activeSpiffs} syncing={syncingHeats} flashingSpiffIds={flashingSpiffIds} />
            <BadgesSection badges={earnedBadges} metrics={liveMetrics} />
          </div>
        </div>
      ) : (
        <LeaderboardSection
          leaderboard={leaderboard}
          loading={leaderboardLoading}
          error={leaderboardError}
          activeRoleTab={leaderboardRoleTab}
          setActiveRoleTab={setLeaderboardRoleTab}
          currentUserId={profile.id}
          showPoints={showPoints}
          leaderboardAsOf={leaderboardAsOf}
        />
      )}

      {toastHeat && <QualificationToast heat={toastHeat} onDismiss={() => setToastHeat(null)} />}
    </PageShell>
    </SisuProfileContext.Provider>
  )
}
