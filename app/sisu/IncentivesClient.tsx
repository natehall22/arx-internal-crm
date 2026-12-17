'use client'

import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useOrgProfile } from '@/hooks/useOrgFeatures'
import { inspectionsSetLabel, roofingOr, t, type ClientOrgProfile } from '@/lib/org-profile'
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
  progressBarColor,
  clamp100,
  formatDataRecency,
  computeOnPaceStatus,
  formatPayoutOnPayroll,
} from '@/lib/incentive-metrics'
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

type ApprovedBonus = {
  id: string
  bonus_type: string
  amount: number
  source_id: string | null
  status: string
  scheduled_pay_date: string | null
}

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

function formatBonusChipLabel(bonus: ApprovedBonus): string {
  const amountLabel = `$${bonus.amount.toLocaleString()}`
  const payDateLabel = bonus.scheduled_pay_date
    ? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(
        new Date(bonus.scheduled_pay_date),
      )
    : null
  if (bonus.status === 'paid') {
    return payDateLabel
      ? `✓ ${amountLabel} paid · ${payDateLabel} payroll`
      : `✓ ${amountLabel} paid`
  }
  return payDateLabel
    ? `✓ ${amountLabel} pays ${payDateLabel}`
    : `✓ ${amountLabel} bonus approved`
}

function DataRecencyLabel({ asOf }: { asOf: Date | string | null | undefined }) {
  if (!asOf) return null
  return (
    <p className="text-[10px] font-medium uppercase tracking-wide text-gray-600">
      Updated {formatDataRecency(asOf)}
    </p>
  )
}

function OnPaceChip({ onPace, label }: { onPace: boolean | null; label: string }) {
  if (onPace === null) return null
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-semibold ${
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
  incentive_badges: {
    name: string
    description: string | null
    icon_key: string
    color_hex: string
    image_url: string | null
  }
}

function initialsFromName(fullName: string) {
  const parts = fullName.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].charAt(0).toUpperCase()
  return `${parts[0].charAt(0)}${parts[parts.length - 1].charAt(0)}`.toUpperCase()
}

function rankBubbleClass(entry: LeaderboardEntry, isCurrentUser: boolean) {
  if (entry.rank === 1) return 'bg-amber-500 text-ink'
  if (entry.rank === 2) return 'bg-gray-300 text-gray-900'
  if (entry.rank === 3) return 'bg-amber-700 text-white'
  if (isCurrentUser) return 'bg-brand-700 text-white'
  return 'bg-gray-200 text-gray-700'
}

function formatRoleLabel(role: string) {
  return role.replace(/_/g, ' ')
}

export function badgeCriteriaHint(badge: BadgeWithEarned, words: SisuWords = sisuWords(null)): string | null {
  if (badge.criteria_value != null && badge.criteria_value > 0) {
    switch (badge.criteria_type) {
      case 'inspections_set_milestone':
      case 'streak_weekly_inspections':
        return `${badge.criteria_value} ${words.inspections}`
      case 'doors_knocked_milestone':
        return `${badge.criteria_value} doors this week`
      case 'closed_sales_milestone':
        return `${badge.criteria_value} sales this month`
      case 'streak_weekly_sales':
        return `${badge.criteria_value} sales`
      default:
        return String(badge.criteria_value)
    }
  }
  if (badge.criteria_type === 'first_inspection_set') return `1 ${words.inspection}`
  if (badge.criteria_type === 'first_closed_sale') return '1 sale'
  return null
}

function EarnedTrophyBadge({
  name,
  iconKey,
  colorHex,
  imageUrl,
  awardedAt,
}: {
  name: string
  iconKey: string
  colorHex: string
  imageUrl: string | null
  awardedAt: string | null
}) {
  const earnedDate = awardedAt
    ? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(
        new Date(awardedAt),
      )
    : null

  const badgeStub: BadgeWithEarned = {
    id: '',
    org_id: '',
    name,
    description: null,
    icon_key: iconKey,
    color_hex: colorHex,
    criteria_type: 'first_inspection_set',
    criteria_value: null,
    is_active: true,
    sort_order: 0,
    image_url: imageUrl,
    created_at: '',
    updated_at: '',
    earned: true,
    awarded_at: awardedAt,
  }

  return (
    <div
      className="min-w-0 rounded-2xl border p-3 sm:p-4 flex flex-col items-center gap-2 text-center bg-gradient-to-b from-white to-surface-subtle"
      style={{
        borderColor: `${colorHex}66`,
        boxShadow: `0 0 20px ${colorHex}20`,
      }}
    >
      <div
        className="rounded-full ring-2 p-0.5"
        style={{ boxShadow: `0 0 12px ${colorHex}40`, outlineColor: `${colorHex}4D` }}
      >
        <BadgeIcon badge={badgeStub} size="lg" />
      </div>
      <p className="w-full text-xs sm:text-sm font-bold text-ink leading-tight break-words hyphens-auto line-clamp-3">{name}</p>
      {earnedDate && <p className="text-xs text-amber-800">Earned {earnedDate}</p>}
      <span className="text-[9px] font-black uppercase tracking-widest text-emerald-700 bg-emerald-50 border border-emerald-600 rounded-full px-2 py-0.5">
        EARNED
      </span>
    </div>
  )
}

export function RepProfileModal({
  entry,
  onClose,
}: {
  entry: LeaderboardEntry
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

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = ''
    }
  }, [onClose])

  const bubbleClass = rankBubbleClass(entry, false)
  const badgeCount = entry.badge_count ?? 0
  const words = useSisuWords()
  const primaryLabel = isSetterLikeRole(entry.role) ? words.inspectionsTitle : 'Sales'

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="w-full max-w-lg rounded-t-3xl bg-white border-t border-surface-line p-6 pb-10 max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={`${entry.full_name} profile`}
      >
        <div className="mx-auto mb-5 h-1 w-10 rounded-full bg-gray-300" />

        <div className="flex items-center gap-3 mb-5">
          <div
            className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-sm font-black ${bubbleClass}`}
          >
            #{entry.rank}
          </div>
          <div
            className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-base font-black ${bubbleClass}`}
          >
            {initialsFromName(entry.full_name)}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-lg font-black text-ink truncate">{entry.full_name}</p>
            <span className="inline-flex mt-1 rounded-full border border-gray-300 bg-white px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-gray-700">
              {formatRoleLabel(entry.role)}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 mb-6">
          <StatChip label={primaryLabel} value={entry.primary_metric} accent memoryKey={`sisu:rep:${entry.user_id}:metric`} />
          <StatChip label="Doors" value={entry.doors_knocked} memoryKey={`sisu:rep:${entry.user_id}:doors`} />
          <StatChip label="Badges" value={badgeCount} memoryKey={`sisu:rep:${entry.user_id}:badges`} />
        </div>

        <h3 className="text-sm font-black text-amber-700 mb-3">🏆 Trophy Case</h3>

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
                name={b.incentive_badges.name}
                iconKey={b.incentive_badges.icon_key}
                colorHex={b.incentive_badges.color_hex}
                imageUrl={b.incentive_badges.image_url}
                awardedAt={b.awarded_at}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ─── Progress bar ──────────────────────────────────────────────────────────────

function ProgressBar({
  pct,
  colorClass,
  height = 'h-2.5',
  memoryKey,
}: {
  pct: number
  colorClass: string
  height?: string
  /** The bar fills from where this person last saw it (the shared FillBar, lib/count-motion.ts rules). */
  memoryKey?: string
}) {
  return <FillBar share={clamp100(pct) / 100} memoryKey={memoryKey} className={`w-full ${height}`} barClassName={colorClass} />
}

// ─── Stat chip ────────────────────────────────────────────────────────────────

function StatChip({
  label,
  value,
  accent = false,
  updatedAt,
  memoryKey,
}: {
  label: string
  value: string | number
  accent?: boolean
  updatedAt?: Date | string | null
  /** A number value counts from what this person last saw under this key; text (a goal, dollars) is drawn as written. */
  memoryKey?: string
}) {
  return (
    <div
      className={`min-w-[5.5rem] flex-1 rounded-xl p-3 text-center ${
        accent ? 'bg-brand-50 border border-brand-200' : 'bg-gray-100 border border-surface-line'
      }`}
    >
      <div className="text-base sm:text-xl font-bold text-ink whitespace-nowrap tabular-nums">{typeof value === 'number' ? <CountTo value={value} memoryKey={memoryKey} /> : value}</div>
      <div className="text-xs text-gray-700 mt-0.5 break-words">{label}</div>
      {updatedAt != null && (
        <div className="mt-1">
          <DataRecencyLabel asOf={updatedAt} />
        </div>
      )}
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
  metricsAsOf: string
  leaderboardAsOf: Date | null
}

function ThisWeekHero({
  isSetterLike,
  metrics,
  goal,
  activeSpiffs,
  leaderboard,
  currentUserId,
  onOpenLeaderboard,
  metricsAsOf,
  leaderboardAsOf,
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
  const barColor = pct != null ? progressBarColor(pct) : 'bg-blue-500'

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
    <section
      className="rounded-2xl overflow-hidden border border-surface-line bg-gradient-to-br from-white via-indigo-50 to-surface-subtle"
    >
      {/* Top accent strip */}
      <div className="h-1 w-full bg-brand-700" />

      <div className="p-6">
        {/* Dominant earnings display */}
        <div className="text-center mb-5">
          <p
            className="text-5xl sm:text-6xl font-black text-amber-800 leading-none tracking-tight"
          >
            <CountTo value={earnedFromHeats} format="money" />
          </p>
          <p className="text-sm font-semibold text-amber-800 mt-2 uppercase tracking-widest">
            won in heats · pays after approval
          </p>
          <div className="mt-2">
            <DataRecencyLabel asOf={metricsAsOf} />
          </div>
        </div>

        {/* Rank mini-widget — tap to open leaderboard */}
        {myRankEntry != null && (
          <button
            type="button"
            onClick={onOpenLeaderboard}
            className="w-full mb-6 rounded-xl border border-brand-600 bg-brand-50 px-4 py-3 text-left transition hover:border-brand-700 hover:bg-brand-100 active:scale-[0.99]"
          >
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-bold text-ink">
                #<CountTo value={myRankEntry.rank} memoryKey={`sisu:hero:rank:${roleTab}`} /> {words.lane(roleTab)}
                {myRankEntry.rank > 1 && gapBehind > 0 && personAbove != null && (
                  <span className="text-brand-700 font-medium">
                    {' '}
                    · <CountTo value={gapBehind} memoryKey={`sisu:hero:gap:${roleTab}`} /> behind {firstNameOnly(personAbove.full_name)}
                  </span>
                )}
                {myRankEntry.rank === 1 && (
                  <span className="text-amber-800 font-medium"> · Leading the pack</span>
                )}
              </p>
              <span className="text-xs font-semibold text-brand-700 shrink-0">View →</span>
            </div>
            {leaderboardAsOf != null && (
              <p className="mt-1.5 text-[10px] text-brand-800 uppercase tracking-wide">
                Rankings updated {formatDataRecency(leaderboardAsOf)}
              </p>
            )}
          </button>
        )}

        <p className="text-xs font-semibold uppercase tracking-widest text-brand-700 mb-4">
          This Week
        </p>

        {/* Primary metric with electric indigo glow */}
        <div className="flex flex-wrap items-end gap-2 sm:gap-3 mb-1">
          <span
            className="text-5xl sm:text-6xl font-black text-ink leading-none tabular-nums"
          >
            <CountTo value={primaryValue} memoryKey="sisu:hero:primary" />
          </span>
          {primaryGoal != null && (
            <span className="text-2xl font-bold text-gray-600 mb-1">/ {primaryGoal}</span>
          )}
        </div>

        <p className="text-sm font-semibold text-gray-800 mb-4">{primaryLabel}</p>

        {/* Progress bar */}
        {pct != null ? (
          <>
            <ProgressBar pct={pct} colorClass={barColor} height="h-3" memoryKey="sisu:hero:bar" />
            <p className="text-xs text-gray-700 mt-2 tabular-nums">
              <CountTo value={primaryValue} memoryKey="sisu:hero:primary" /> of {primaryGoal} —{' '}
              <span
                className={
                  pct >= 80
                    ? 'text-emerald-700 font-semibold'
                    : pct >= 50
                    ? 'text-amber-800 font-semibold'
                    : 'text-blue-700 font-semibold'
                }
              >
                <CountTo value={Math.round(pct)} format="percent" memoryKey="sisu:hero:pct" /> to goal
              </span>
            </p>
          </>
        ) : (
          <p className="text-xs text-gray-700 mt-1">No goal set — contact your manager to set a target.</p>
        )}

        {/* On-pace signal */}
        <div className="mt-3 flex flex-wrap gap-2">
          {isSetterLike ? (
            <>
              <OnPaceChip onPace={pace.inspections} label={words.inspections} />
              {goal?.weekly_doors_target != null && (
                <OnPaceChip onPace={pace.doors} label="doors" />
              )}
            </>
          ) : (
            <OnPaceChip onPace={pace.sales} label="sales" />
          )}
        </div>

        {/* Secondary chips */}
        <div className="flex flex-wrap gap-2 mt-5">
          {isSetterLike ? (
            <>
              <StatChip label="Doors Knocked" value={metrics.doorsKnocked} updatedAt={metricsAsOf} memoryKey="sisu:hero:doors" />
              <StatChip label="Closed Sales" value={metrics.closedSales} updatedAt={metricsAsOf} memoryKey="sisu:hero:sales" />
              {goal?.weekly_doors_target != null && (
                <StatChip
                  label="Door Goal"
                  value={`${metrics.doorsKnocked}/${goal.weekly_doors_target}`}
                  accent
                />
              )}
            </>
          ) : (
            <>
              <StatChip label={words.inspectionsSet} value={metrics.inspectionsSet} updatedAt={metricsAsOf} memoryKey="sisu:hero:insp" />
              <StatChip label="Doors Knocked" value={metrics.doorsKnocked} updatedAt={metricsAsOf} memoryKey="sisu:hero:doors2" />
              {goal?.weekly_revenue_target != null && (
                <StatChip label="Rev Goal" value={`$${goal.weekly_revenue_target.toLocaleString()}`} accent />
              )}
            </>
          )}
        </div>
      </div>
    </section>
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
}

type LeaderboardResponse = {
  setters: LeaderboardEntry[]
  closers: LeaderboardEntry[]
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
): Promise<LeaderboardResponse | null> {
  const response = await fetch(`/api/sisu/leaderboard?${leaderboardFilterQuery(filter)}`, {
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
    row.closers.every(isLeaderboardEntry)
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

function badgeProgressValue(
  badge: BadgeWithEarned,
  metrics: LiveMetrics,
): { current: number; target: number } | null {
  if (badge.earned) return null

  const target = badge.criteria_value
  if (target == null || target <= 0) {
    if (badge.criteria_type === 'first_inspection_set') {
      return { current: metrics.inspectionsSet, target: 1 }
    }
    if (badge.criteria_type === 'first_closed_sale') {
      return { current: metrics.closedSales, target: 1 }
    }
    return null
  }

  switch (badge.criteria_type) {
    case 'inspections_set_milestone':
    case 'streak_weekly_inspections':
      return { current: metrics.inspectionsSet, target }
    case 'doors_knocked_milestone':
      return { current: metrics.doorsKnockedForBadge, target }
    case 'closed_sales_milestone':
      return { current: metrics.closedSalesMonth, target }
    case 'streak_weekly_sales':
      return { current: metrics.closedSales, target }
    default:
      return null
  }
}

function findNextUnlockBadge(badges: BadgeWithEarned[], metrics: LiveMetrics) {
  let closest: { badge: BadgeWithEarned; current: number; target: number; pct: number } | null =
    null

  for (const badge of badges) {
    const progress = badgeProgressValue(badge, metrics)
    if (!progress || progress.current >= progress.target) continue

    const pct = progress.current / progress.target
    if (!closest || pct > closest.pct) {
      closest = { badge, ...progress, pct }
    }
  }

  return closest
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
  const barColor = progressBarColor(pct)
  const reward = formatReward(spiff)
  // A dollars heat (closed revenue) is money: never remembered (it counts and fills only on a live change).
  const heatKey = (part: string) => (spiff.trigger_metric === 'closed_revenue' ? undefined : `sisu:heat:${spiff.id}:${part}`)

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
      className={`relative flex-shrink-0 w-[min(18rem,85vw)] sm:w-72 rounded-2xl border p-5 flex flex-col gap-3 transition-all ${
        spiff.qualified
          ? 'border-emerald-600 bg-gradient-to-br from-emerald-50 to-white shadow-[0_0_20px_rgba(16,185,129,0.15)]'
          : `${urgencyBorderClass} bg-white`
      } ${isQualificationFlashing ? 'ring-2 ring-emerald-400' : 'ring-0 ring-transparent'}`}
    >
      {/* Urgency badge */}
      {isLastChance && (
        <div className="absolute top-3 left-3 rounded-full bg-red-600 px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wider text-white shadow-lg">
          LAST CHANCE
        </div>
      )}
      {isHurry && (
        <div className="absolute top-3 left-3 rounded-full bg-amber-500 px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wider text-gray-900 shadow-lg">
          HURRY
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
        <span className="text-xl font-black text-amber-700 shrink-0">{reward}</span>
      </div>
      <div>
        {spiff.description && (
          <p className="text-xs text-gray-600 mt-1 line-clamp-2">{spiff.description}</p>
        )}
      </div>

      {/* Metric + threshold */}
      <div className="text-sm text-gray-700">
        <span className="font-medium text-ink">{heatMetricLabel(spiff.trigger_metric)}</span>
        {': '}
        <span className="text-brand-700 font-bold">{spiff.threshold.toLocaleString()}</span>
        {' target'}
      </div>

      {/* Progress */}
      <div>
        <div className="flex justify-between items-baseline mb-1.5 text-xs text-gray-600 tabular-nums">
          <span>
            <CountTo value={spiff.currentValue} memoryKey={heatKey('n')} /> / {Number(spiff.threshold).toLocaleString()}
          </span>
          <span className={pct >= 100 ? 'text-emerald-700 font-semibold' : ''}><CountTo value={Math.round(pct)} format="percent" memoryKey={heatKey('pct')} /></span>
        </div>
        <div className="relative">
          <ProgressBar pct={pct} colorClass={barColor} memoryKey={heatKey('bar')} />
          {isSyncing && (
            <span className="absolute right-1 top-1/2 h-1.5 w-1.5 -translate-y-1/2 rounded-full bg-emerald-600 animate-pulse shadow-[0_0_8px_rgba(110,231,183,0.9)]" />
          )}
        </div>
      </div>

      {/* Footer row */}
      <div className="flex flex-col items-end gap-1 mt-auto pt-1">
        {spiff.qualified && spiff.payout_amount != null && spiff.payout_amount > 0 && (
          <p className="text-xs font-semibold text-emerald-800 text-right">
            {formatPayoutOnPayroll(spiff.payout_amount, spiff.payroll_pay_date ?? null)}
          </p>
        )}
        <span className={`text-xs font-medium flex items-center gap-1 ${
          isUrgent ? 'text-red-700' : countdownLabel === 'Ended' ? 'text-gray-600' : 'text-amber-700'
        }`}>
          {isUrgent && <span className="w-1.5 h-1.5 rounded-full bg-red-600 animate-pulse inline-block" />}
          {countdownLabel}
        </span>
      </div>
    </div>
  )
}

function SpiffsSection({
  spiffs,
  syncing,
  flashingSpiffIds,
  syncedAt,
}: {
  spiffs: HeatWithProgress[]
  syncing: boolean
  flashingSpiffIds: Set<string>
  syncedAt: Date | null
}) {
  return (
    <section>
      <div className="flex items-center justify-between gap-2 mb-4">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-bold text-ink">Active Heats</h2>
          {spiffs.length > 0 && (
            <span className="rounded-full bg-brand-700 text-white text-xs font-bold px-2 py-0.5">
              {spiffs.length}
            </span>
          )}
        </div>
        {syncing ? (
          <span className="text-[10px] text-gray-600 uppercase tracking-wide">Syncing…</span>
        ) : (
          <DataRecencyLabel asOf={syncedAt} />
        )}
      </div>

      {spiffs.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-gray-300 bg-surface-subtle p-8 text-center">
          <div className="text-4xl mb-3">🎯</div>
          <p className="font-semibold text-gray-700">No active Heats right now</p>
          <p className="text-sm text-gray-600 mt-1">
            Something good is coming. Check back soon.
          </p>
        </div>
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-2 -mx-4 px-4 snap-x snap-mandatory">
          {spiffs.map((s) => (
            <div key={s.id} className="snap-start">
              <SpiffCard
                spiff={s}
                isSyncing={syncing}
                isQualificationFlashing={flashingSpiffIds.has(s.id)}
              />
            </div>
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
      <div
        className={`${dim} rounded-full overflow-hidden flex-shrink-0 ${dimmed ? 'grayscale opacity-80' : ''}`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={badge.image_url}
          alt={badge.name}
          className="h-full w-full object-cover object-center"
        />
      </div>
    )
  }

  return (
    <div
      className={`${dim} rounded-full flex items-center justify-center shadow-inner ${dimmed ? 'grayscale opacity-80 bg-gray-200' : ''}`}
      style={dimmed ? undefined : { backgroundColor: `${badge.color_hex}33`, outline: `2px solid ${badge.color_hex}55` }}
    >
      {emoji}
    </div>
  )
}

function BadgeItem({ badge }: { badge: BadgeWithEarned }) {
  const words = useSisuWords()
  const criteriaHint = badgeCriteriaHint(badge, words)

  return (
    <div className="rounded-2xl border border-dashed border-gray-400 bg-white p-3 flex flex-col items-center gap-2 text-center">
      <div className="relative">
        <BadgeIcon badge={badge} size="sm" dimmed />
        <span className="absolute inset-0 flex items-center justify-center text-[10px]">🔒</span>
      </div>
      <p className="w-full text-xs font-medium text-gray-700 leading-tight break-words hyphens-auto line-clamp-3">{badge.name}</p>
      {criteriaHint && (
        <p className="text-[10px] text-gray-600 leading-tight">{criteriaHint}</p>
      )}
    </div>
  )
}

function BadgesSection({
  badges,
  metrics,
  metricsAsOf,
}: {
  badges: BadgeWithEarned[]
  metrics: LiveMetrics
  metricsAsOf: string
}) {
  const earned = badges.filter((b) => b.earned)
  const locked = badges.filter((b) => !b.earned)
  const nextUnlock = findNextUnlockBadge(badges, metrics)

  if (badges.length === 0) return null

  const nextUnlockPct = nextUnlock != null ? nextUnlock.pct : 0

  return (
    <section>
      <div className="flex items-center justify-between gap-2 mb-5">
        <div className="flex items-center gap-3">
          <span className="text-2xl">🏆</span>
          <div>
            <h2 className="text-lg font-black text-ink tracking-tight">Trophy Case</h2>
            <p className="text-xs text-amber-800 font-semibold uppercase tracking-widest">
              {earned.length} earned
            </p>
          </div>
        </div>
        <DataRecencyLabel asOf={metricsAsOf} />
      </div>


      {earned.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-gray-300 bg-surface-subtle p-8 text-center mb-4">
          <div className="text-4xl mb-2">🎯</div>
          <p className="font-bold text-ink">Start your trophy case</p>
          <p className="text-sm text-gray-600 mt-1">Hit your first milestone to earn a badge.</p>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 mb-4">
          {earned.map((b) => (
            <EarnedTrophyBadge
              key={b.id}
              name={b.name}
              iconKey={b.icon_key}
              colorHex={b.color_hex}
              imageUrl={b.image_url}
              awardedAt={b.awarded_at}
            />
          ))}
        </div>
      )}

      {locked.length > 0 && (
        <div className="mt-2">
          <p className="text-xs text-gray-600 font-semibold uppercase tracking-widest mb-3">
            Up for grabs · {locked.length}
          </p>
          <div className="grid grid-cols-2 gap-3">
            {locked.map((b) => (
              <BadgeItem key={b.id} badge={b} />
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
  boardKey,
  rankKey,
}: {
  /** The row's id for the rank slide (useRankSlide). */
  rankKey: string
  /** Where this board's numbers are remembered (the role tab + the period / scope), so each board counts from its own last look. */
  boardKey: string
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

  return (
    <button
      type="button"
      data-rank-key={rankKey}
      onClick={onTap}
      className={`group w-full rounded-2xl border p-4 text-left transition hover:border-gray-500 ${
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
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 min-w-0">
              <p className="truncate text-sm font-bold text-ink">
                {privateDisplayName(entry.full_name)}
              </p>
              {isHustleAward && (
                <span className="ml-2 text-[10px] rounded-full bg-orange-100 text-orange-800 px-2 py-0.5 font-medium shrink-0">
                  🔥 Hustle
                </span>
              )}
            </div>
            <div className="shrink-0 text-right">
              <p className="text-base font-black text-ink tabular-nums"><CountTo value={entry.primary_metric} memoryKey={`sisu:lb:${boardKey}:${entry.user_id}:m`} /></p>
              <p className="text-[10px] uppercase tracking-wide text-gray-600">{primaryLabel}</p>
              {entry.rank > 1 && gapToNext > 0 && (
                <p className="text-[10px] text-gray-600 mt-0.5 tabular-nums">
                  <CountTo value={gapToNext} memoryKey={`sisu:lb:${boardKey}:${entry.user_id}:gap`} /> behind #{entry.rank - 1}
                </p>
              )}
            </div>
          </div>
          <FillBar share={clamp100(barPct) / 100} memoryKey={`sisu:lb:${boardKey}:${entry.user_id}:bar`} className="mt-2 h-1.5" barClassName="bg-brand-500" />
          <p className="mt-1.5 text-xs text-gray-600 tabular-nums">
            <CountTo value={entry.doors_knocked} memoryKey={`sisu:lb:${boardKey}:${entry.user_id}:doors`} /> doors knocked
          </p>
          {badgeCount > 0 && (
            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-amber-700 mt-0.5">
              🏅 {badgeCount} {badgeCount === 1 ? 'badge' : 'badges'}
            </span>
          )}
        </div>
        <span className="shrink-0 text-sm text-gray-600 max-sm:opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
          →
        </span>
      </div>
    </button>
  )
}

type LeaderboardViewTab = 'rankings' | 'movers'

function LeaderboardMoverRow({
  boardKey,
  entry,
  delta,
  primaryLabel,
  isCurrentUser,
  windowLabel,
}: {
  boardKey: string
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
      : 'text-gray-600'

  return (
    <div
      className={`rounded-2xl border p-4 ${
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
          <p className="text-xs text-gray-600 mt-0.5 tabular-nums">
            <CountTo value={entry.primary_metric} memoryKey={`sisu:lb:${boardKey}:${entry.user_id}:m`} /> {primaryLabel}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className={`text-lg font-black ${deltaClass}`}>{deltaLabel}</p>
          <p className="text-[10px] uppercase tracking-wide text-gray-600 mt-0.5">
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
    'min-h-tap rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-base font-semibold text-ink sm:text-xs focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500'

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
        <div className="flex items-center gap-1.5">
          <input
            type="date"
            value={filter.customStartDate}
            max={filter.customEndDate || undefined}
            onChange={(e) => onChange({ ...filter, customStartDate: e.target.value })}
            aria-label="Custom range start date"
            className={controlClass}
          />
          <span className="text-xs font-semibold text-gray-700">to</span>
          <input
            type="date"
            value={filter.customEndDate}
            min={filter.customStartDate || undefined}
            onChange={(e) => onChange({ ...filter, customEndDate: e.target.value })}
            aria-label="Custom range end date"
            className={controlClass}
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
}: {
  /** Default ("this week") leaderboard loaded by the page — reused so the default view costs no extra fetch. */
  leaderboard: LeaderboardResponse | null
  loading: boolean
  error: boolean
  activeRoleTab: LeaderboardRoleTab
  setActiveRoleTab: (tab: LeaderboardRoleTab) => void
  currentUserId: string
  leaderboardAsOf: Date | null
}) {
  const words = useSisuWords()
  const [viewTab, setViewTab] = useState<LeaderboardViewTab>('rankings')
  const [showFullList, setShowFullList] = useState(false)
  const [profileEntry, setProfileEntry] = useState<LeaderboardEntry | null>(null)
  const [filter, setFilter] = useState<LeaderboardFilter>(DEFAULT_LEADERBOARD_FILTER)
  const [filtered, setFiltered] = useState<{
    data: LeaderboardResponse | null
    asOf: Date | null
    loading: boolean
    error: boolean
  } | null>(null)

  const isDefaultFilter =
    filter.timeFrame === DEFAULT_LEADERBOARD_FILTER.timeFrame && filter.scope === DEFAULT_LEADERBOARD_FILTER.scope
  const filterKey = leaderboardFilterKey(filter)
  const periodLabel = leaderboardPeriodLabel(filter)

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
      data: current?.data ?? null,
      asOf: current?.asOf ?? null,
      loading: true,
      error: false,
    }))

    fetchLeaderboard(filter, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return
        setFiltered({
          data,
          asOf: data?.asOf ? new Date(data.asOf) : new Date(),
          loading: false,
          error: data === null,
        })
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setFiltered({ data: null, asOf: null, loading: false, error: true })
      })

    return () => controller.abort()
    // filterKey collapses the three filter fields into one dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, isDefaultFilter])

  const activeData = isDefaultFilter ? leaderboard : filtered?.data ?? null
  const activeLoading = isDefaultFilter ? loading : filtered?.loading ?? true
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
  const rows = useMemo(() => activeData?.[activeRoleTab] ?? [], [activeData, activeRoleTab])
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
    (entry) => entry.primary_metric > 0 || entry.doors_knocked > 0,
  )
  const primaryLabel = activeRoleTab === 'setters' ? 'set' : 'sales'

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
    if (rows.length === 0) return null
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
    <section ref={listRef} className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-bold text-ink">Leaderboard</h2>
          <p className="text-xs capitalize text-gray-700">{periodLabel}</p>
          {activeAsOf != null && !activeLoading && (
            <p className="text-[10px] text-gray-600 mt-0.5 uppercase tracking-wide">
              Updated {formatDataRecency(activeAsOf)}
            </p>
          )}
        </div>
        <div className="grid grid-cols-2 rounded-full border border-surface-line bg-white p-1 text-xs font-bold shrink-0">
          {(['setters', 'closers'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setActiveRoleTab(tab)}
              className={`min-h-tap rounded-full px-3 py-1.5 transition ${
                activeRoleTab === tab
                  ? 'bg-brand-700 text-white'
                  : 'text-gray-600 hover:text-ink'
              }`}
            >
              {words.lane(tab)}
            </button>
          ))}
        </div>
      </div>

      <div role="group" aria-label="Leaderboard scope" className="grid grid-cols-3 rounded-full border border-surface-line bg-white p-1 text-xs font-bold">
        {LEADERBOARD_SCOPES.map((scope) => (
          <button
            key={scope}
            type="button"
            aria-pressed={activeScope === scope}
            onClick={() => setFilter({ ...filter, scope })}
            className={`min-h-tap rounded-full px-3 py-1.5 transition ${
              activeScope === scope ? 'bg-brand-700 text-white' : 'text-ink hover:bg-surface-subtle'
            }`}
          >
            {SCOPE_LABELS[scope]}
          </button>
        ))}
      </div>

      <LeaderboardFilterControls filter={filter} onChange={setFilter} />

      <div className="grid grid-cols-2 rounded-full border border-surface-line bg-white p-1 text-xs font-bold">
        {([
          ['rankings', 'Rankings'],
          ['movers', 'Top Movers'],
        ] as const).map(([tab, label]) => (
          <button
            key={tab}
            type="button"
            onClick={() => setViewTab(tab)}
            className={`min-h-tap rounded-full px-3 py-1.5 transition ${
              viewTab === tab
                ? 'bg-violet-600 text-white'
                : 'text-gray-600 hover:text-ink'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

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
          {periodEnded ? `No activity for ${periodLabel}.` : `No activity for ${periodLabel} yet. Be the first.`}
        </div>
      ) : viewTab === 'movers' ? (
        <div className="space-y-2">
          {!hasMoverData && (
            <p className="text-xs text-gray-600 text-center pb-1">
              {movementWindow === null ? 'Movement shows on periods longer than a day.' : `No rank changes ${moverWindowLabel} yet.`}
            </p>
          )}
          {moverRows.map(({ entry, delta }) => (
            <LeaderboardMoverRow
              key={entry.user_id}
              boardKey={boardKey}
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
                  boardKey={boardKey}
                  rankKey={entry.user_id}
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
          onClose={() => setProfileEntry(null)}
        />
      )}
    </section>
  )
}

// ─── Status bar ───────────────────────────────────────────────────────────────

function StatusBar({
  activeSpiffs,
  leaderboard,
  currentUserId,
  isSetterLike,
  approvedBonuses,
  onOpenLeaderboard,
  metrics,
  goal,
}: {
  activeSpiffs: HeatWithProgress[]
  leaderboard: LeaderboardResponse | null
  currentUserId: string
  isSetterLike: boolean
  approvedBonuses: ApprovedBonus[]
  onOpenLeaderboard: () => void
  metrics: LiveMetrics
  goal: UserIncentiveGoal | null
}) {
  const words = useSisuWords()
  const pace = computeOnPaceStatus(metrics, goal)
  const earnedFromHeats = cashWonFromHeats(activeSpiffs)

  const roleTab: LeaderboardRoleTab = isSetterLike ? 'setters' : 'closers'
  const roleRows = leaderboard?.[roleTab] ?? []
  const myRankEntry = roleRows.find((e) => e.user_id === currentUserId)


  const chips: {
    label: string
    value: string
    amber?: boolean
    onClick?: () => void
    key?: string
  }[] = []

  if (earnedFromHeats > 0) {
    chips.push({ label: 'Won', value: `$${earnedFromHeats.toLocaleString()}`, amber: true })
  }

  if (myRankEntry) {
    chips.push({
      label: `${words.lane(roleTab)} rank`,
      value: `#${myRankEntry.rank}`,
      onClick: onOpenLeaderboard,
    })
  }



  const primaryPace = isSetterLike ? pace.inspections : pace.sales
  if (primaryPace != null) {
    chips.push({
      label: 'Pace',
      value: primaryPace ? 'On track' : 'Behind',
      amber: primaryPace,
    })
  }

  if (chips.length === 0) return null

  return (
    <div className="flex flex-wrap gap-2">
      {chips.map((chip) => (
        <button
          key={chip.key ?? chip.label}
          type="button"
          disabled={!chip.onClick}
          onClick={chip.onClick}
          className={`flex min-h-tap items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
            chip.amber
              ? 'border-amber-600 bg-amber-50 text-amber-800'
              : chip.onClick
              ? 'border-brand-600 bg-brand-50 text-brand-700 hover:border-brand-700 cursor-pointer'
              : 'border-gray-300 bg-white text-gray-700 cursor-default'
          }`}
        >
          <span className="text-gray-600 font-normal">{chip.label}</span>
          <span>{chip.value}</span>
          {chip.onClick && <span className="text-brand-700 ml-0.5">→</span>}
        </button>
      ))}
    </div>
  )
}

// ─── Qualification toast ──────────────────────────────────────────────────────

function QualificationToast({ heat, onDismiss }: { heat: HeatWithProgress; onDismiss: () => void }) {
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
              {heat.reward_type === 'cash' ? `${formatReward(heat)} pending payroll approval.` : `${formatReward(heat)}.`}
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
  approvedBonuses: ApprovedBonus[]
  metricsAsOf: string
  /** The company's industry profile, resolved on the server (first paint in its own words). Left out = roofing until loaded. */
  orgProfile?: ClientOrgProfile | null
}

export default function IncentivesClient({
  profile,
  liveMetrics,
  goal,
  activeSpiffs: initialActiveSpiffs,
  earnedBadges,
  isSetterLike,
  approvedBonuses,
  metricsAsOf,
  orgProfile,
}: IncentivesClientProps) {
  const companyProfile = useOrgProfile(orgProfile)
  const [activeSpiffs, setActiveSpiffs] = useState(initialActiveSpiffs)
  const [syncingHeats, setSyncingHeats] = useState(false)
  const [spiffsSyncedAt, setSpiffsSyncedAt] = useState<Date | null>(null)
  const [leaderboardAsOf, setLeaderboardAsOf] = useState<Date | null>(null)
  const [flashingSpiffIds, setFlashingSpiffIds] = useState<Set<string>>(() => new Set())
  const [toastHeat, setToastHeat] = useState<HeatWithProgress | null>(null)
  const [mainView, setMainView] = useState<MainView>('stats')
  const isManager = [
    'manager', 'sales_manager', 'setter_manager', 'regional_manager',
    'regional_setter_manager', 'admin', 'owner', 'operations',
  ].includes(profile.role ?? '')
  const [leaderboardRoleTab, setLeaderboardRoleTab] = useState<LeaderboardRoleTab>(
    isSetterLike ? 'setters' : isManager ? 'setters' : 'closers',
  )
  const [leaderboard, setLeaderboard] = useState<LeaderboardResponse | null>(null)
  const [leaderboardLoading, setLeaderboardLoading] = useState(true)
  const [leaderboardError, setLeaderboardError] = useState(false)
  const initialActiveSpiffsRef = useRef(initialActiveSpiffs)
  const profileIdRef = useRef(profile.id)
  const hour = new Date().getHours()
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'
  const initials = (profile.full_name ?? '')
    .split(' ')
    .map((n: string) => n[0])
    .slice(0, 2)
    .join('')
    .toUpperCase() || '?'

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

        if (!cancelled) setSpiffsSyncedAt(new Date())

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
    <main className="max-w-2xl mx-auto px-4 pb-16 pt-6 space-y-8">
      {/* Branded hero header + tab switcher */}
      <div className="space-y-3">
        <div className="relative overflow-hidden rounded-2xl border border-brand-200 bg-gradient-to-br from-white via-indigo-50 to-surface-subtle px-4 py-4 shadow-sm sm:px-5 sm:py-4">
          <div
            className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-brand-500/50 to-transparent"
            aria-hidden="true"
          />
          <div
            className="pointer-events-none absolute -right-6 -top-10 h-28 w-28 rounded-full bg-brand-500/15 blur-3xl"
            aria-hidden="true"
          />
          <div
            className="pointer-events-none absolute -bottom-6 left-4 h-20 w-20 rounded-full bg-amber-500/10 blur-2xl"
            aria-hidden="true"
          />

          <div className="relative flex items-center gap-3 sm:gap-4">
            <div className="relative shrink-0">
              <div
                className="absolute -inset-0.5 rounded-full bg-gradient-to-br from-brand-500/70 to-violet-600/70 opacity-75 blur-[2px]"
                aria-hidden="true"
              />
              <div
                className="relative flex h-11 w-11 items-center justify-center rounded-full border border-brand-200 bg-white text-sm font-bold text-ink ring-1 ring-brand-500/40 sm:h-12 sm:w-12"
                aria-hidden="true"
              >
                {initials}
              </div>
            </div>

            <div className="min-w-0 flex-1">
              <p className="mb-2 text-[11px] font-medium uppercase tracking-[0.12em] text-gray-600">
                {greeting}
              </p>

              <img
                src="/brand/sisu-logo-dark.svg"
                alt="Sisu"
                width={116}
                height={60}
                className="h-7 w-auto max-w-[min(100%,11rem)] object-contain object-left sm:h-8"
              />

              <p className="mt-1.5 text-[10px] font-bold uppercase tracking-[0.28em] text-amber-800 sm:text-[11px]">
                GRIT PAYS
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 rounded-2xl border border-surface-line bg-white p-1 text-sm font-bold ">
          {([
            ['stats', 'My Sisu'],
            ['leaderboard', 'Leaderboard'],
          ] as const).map(([view, label]) => (
            <button
              key={view}
              type="button"
              onClick={() => setMainView(view)}
              className={`min-h-tap rounded-xl px-4 py-2.5 transition-all duration-150 ${
                mainView === view
                  ? 'bg-brand-700 text-white shadow-sm ring-1 ring-brand-500/30'
                  : 'text-gray-600 hover:bg-gray-100 hover:text-ink'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Status bar — always visible regardless of tab */}
      <StatusBar
        activeSpiffs={activeSpiffs}
        leaderboard={leaderboard}
        currentUserId={profile.id}
        isSetterLike={isSetterLike}
        approvedBonuses={approvedBonuses}
        onOpenLeaderboard={() => setMainView('leaderboard')}
        metrics={liveMetrics}
        goal={goal}
      />

      {mainView === 'stats' ? (
        <>
          {/* Section 1 — Badges */}
          <BadgesSection badges={earnedBadges} metrics={liveMetrics} metricsAsOf={metricsAsOf} />

          {/* Section 2 — Hero */}
          <ThisWeekHero
            isSetterLike={isSetterLike}
            metrics={liveMetrics}
            goal={goal}
            activeSpiffs={activeSpiffs}
            leaderboard={leaderboard}
            currentUserId={profile.id}
            onOpenLeaderboard={() => setMainView('leaderboard')}
            metricsAsOf={metricsAsOf}
            leaderboardAsOf={leaderboardAsOf}
          />


          {/* Section 4 — SPIFFs */}
          <SpiffsSection
            spiffs={activeSpiffs}
            syncing={syncingHeats}
            flashingSpiffIds={flashingSpiffIds}
            syncedAt={spiffsSyncedAt ?? new Date(metricsAsOf)}
          />
        </>
      ) : (
        <LeaderboardSection
          leaderboard={leaderboard}
          loading={leaderboardLoading}
          error={leaderboardError}
          activeRoleTab={leaderboardRoleTab}
          setActiveRoleTab={setLeaderboardRoleTab}
          currentUserId={profile.id}
          leaderboardAsOf={leaderboardAsOf}
        />
      )}

      {toastHeat && <QualificationToast heat={toastHeat} onDismiss={() => setToastHeat(null)} />}
    </main>
    </SisuProfileContext.Provider>
  )
}
