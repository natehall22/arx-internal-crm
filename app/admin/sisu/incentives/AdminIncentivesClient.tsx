'use client'

import { useState, useEffect, useCallback } from 'react'
import { heatWinOnPayroll, ON_PAYROLL_LABEL } from '@/lib/sisu-cash'
import { usePathname, useRouter } from 'next/navigation'
import type {
  Heat,
  HeatAchievement,
  IncentiveCycle,
  IncentiveBadge,
  UserBadge,
  HeatTriggerMetric,
  HeatRewardType,
  HeatStatus,
  IncentiveCycleCadence,
  BadgeCriteriaType,
} from '@/lib/types/incentive'
import { isHeatMetric } from '@/lib/sisu-heat-input'
import { toast } from '@/components/ui/toast'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { todayYmd } from '@/lib/timezone'
import { addDaysYmd } from '@/lib/service-plans'
import { useOrgTimeZone } from '@/hooks/useOrgFeatures'

// ─── helpers ────────────────────────────────────────────────────────────────

const TRIGGER_METRIC_LABELS: Record<HeatTriggerMetric, string> = {
  inspections_set: 'Inspections Set',
  inspections_sat: 'Inspections Sat',
  closed_sales: 'Closed Sales',
  closed_revenue: 'Closed Revenue ($)',
  doors_knocked: 'Doors Knocked',
  close_rate: 'Close Rate (%)',
  upgrade_attached: 'Upgrade Attached',
  soft_wash_sales: 'Soft wash sales',
}

const THRESHOLD_LABELS: Record<HeatTriggerMetric, string> = {
  inspections_set: 'Number of inspections',
  inspections_sat: 'Number of sat inspections',
  closed_sales: 'Number of closed sales',
  closed_revenue: 'Revenue target ($)',
  doors_knocked: 'Number of doors knocked',
  close_rate: 'Close rate target (%)',
  upgrade_attached: 'Number of upgrades attached',
  soft_wash_sales: 'Number of soft wash sales',
}

/** How a reward type reads on its button. */
const REWARD_TYPE_LABELS: Record<HeatRewardType, string> = { cash: 'Cash', gift_card: 'Gift Card', recognition: 'Recognition Only', prize: 'Prize' }
/** A reward with no dollar amount (recognition, or a prize: a thing handed out). */
const rewardHasNoAmount = (t: HeatRewardType) => t === 'recognition' || t === 'prize'
/** One line for a heat's reward in the list and the review step ("Prize · Company hat", "$100", "Recognition"). */
function rewardSummary(h: { reward_type: HeatRewardType; reward_amount: number | string | null; reward_note: string | null }): string {
  if (h.reward_type === 'recognition') return 'Recognition'
  if (h.reward_type === 'prize') return h.reward_note ? `Prize · ${h.reward_note}` : 'Prize'
  return `$${h.reward_amount || 0}${h.reward_type === 'gift_card' ? ' (gift card)' : ''}`
}

type HeatOptionsState = { metrics: HeatTriggerMetric[]; rewardTypes: HeatRewardType[]; prizeItems: Array<{ id: string; name: string }> }

const BADGE_CRITERIA_LABELS: Record<BadgeCriteriaType, string> = {
  // Auto-awarded by the sync engine (api/sisu/sync)
  first_inspection_set: 'First Inspection Set',
  first_closed_sale: 'First Closed Sale',
  doors_knocked_milestone: 'Doors Knocked Milestone (weekly threshold)',
  closed_sales_milestone: 'Closed Sales Milestone (this month)',
  // Shown in UI; auto-award not wired yet — use manual award or wait for engine
  inspections_set_milestone: 'Inspections Set Milestone (this week)',
  streak_weekly_inspections: 'Streak: Weekly Inspections',
  streak_weekly_sales: 'Streak: Weekly Sales',
  close_rate_threshold: 'Close Rate Threshold',
  // Manual-only: these are awarded by admins — no automated trigger exists
  spiff_winner: 'Heat Winner',
  top_leaderboard: 'Top Leaderboard',
}

const ELIGIBLE_ROLE_OPTIONS = [
  { value: 'setter', label: 'Field Marketer / Setter' },
  { value: 'sales_rep', label: 'Closer' },
  { value: 'sales_manager', label: 'Sales Manager' },
]

const CRITERIA_VALUE_REQUIRED: BadgeCriteriaType[] = [
  'inspections_set_milestone',
  'closed_sales_milestone',
  'doors_knocked_milestone',
  'streak_weekly_inspections',
  'streak_weekly_sales',
  'close_rate_threshold',
]

function statusBadge(status: HeatStatus) {
  const classes: Record<HeatStatus, string> = {
    draft: 'bg-slate-800 text-slate-400',
    active: 'bg-emerald-500/15 text-emerald-300',
    completed: 'bg-blue-500/15 text-blue-300',
    cancelled: 'bg-red-500/15 text-red-300',
  }
  return (
    <span className={`px-2 py-1 text-xs rounded-full font-medium ${classes[status]}`}>
      {status.charAt(0).toUpperCase() + status.slice(1)}
    </span>
  )
}

// ─── types ───────────────────────────────────────────────────────────────────

interface SimpleUser {
  id: string
  full_name: string
  role: string
}

interface HeatFormState {
  name: string
  description: string
  trigger_metric: HeatTriggerMetric
  threshold: string
  reward_type: HeatRewardType
  reward_amount: string
  reward_note: string
  eligible_roles: string[]
  is_public: boolean
  starts_at: string
  ends_at: string
  status: HeatStatus
}

interface CycleFormState {
  cadence: IncentiveCycleCadence
  label: string
  starts_at: string
  ends_at: string
}

interface BadgeFormState {
  name: string
  description: string
  icon_key: string
  color_hex: string
  criteria_type: BadgeCriteriaType
  criteria_value: string
  is_active: boolean
}

// ─── defaults ────────────────────────────────────────────────────────────────

function defaultHeatForm(timeZone: string, rewardTypes: readonly HeatRewardType[] = ['cash']): HeatFormState {
  const today = todayYmd(timeZone)
  const oneWeek = addDaysYmd(todayYmd(timeZone), 7)
  return {
    name: '',
    description: '',
    trigger_metric: 'inspections_set',
    threshold: '',
    reward_type: rewardTypes.includes('cash') ? 'cash' : 'recognition',
    reward_amount: '',
    reward_note: '',
    eligible_roles: [],
    is_public: true,
    starts_at: today,
    ends_at: oneWeek,
    status: 'draft',
  }
}

function defaultCycleForm(timeZone: string): CycleFormState {
  const today = todayYmd(timeZone)
  const oneWeek = addDaysYmd(todayYmd(timeZone), 7)
  return {
    cadence: 'weekly',
    label: '',
    starts_at: today,
    ends_at: oneWeek,
  }
}

function defaultBadgeForm(): BadgeFormState {
  return {
    name: '',
    description: '',
    icon_key: 'star',
    color_hex: '#F59E0B',
    criteria_type: 'first_inspection_set',
    criteria_value: '',
    is_active: true,
  }
}

// ─── Heat wizard step components ────────────────────────────────────────────

function HeatStep1({
  form,
  setForm,
  metrics,
}: {
  form: HeatFormState
  setForm: React.Dispatch<React.SetStateAction<HeatFormState>>
  /** What this company may count now (the server's `heatOptions.metrics`; soft wash sales only with the switch on). */
  metrics: HeatTriggerMetric[]
}) {
  return (
    <div className="space-y-4">
      <h3 className="font-semibold text-white">Step 1 — What are we rewarding?</h3>
      <div>
        <label className="block text-sm font-medium text-slate-300 mb-1">Name</label>
        <input
          type="text"
          value={form.name}
          onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
          className="w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
          placeholder="e.g., June Inspection Blitz"
        />
      </div>
      <div>
        <label className="block text-sm font-medium text-slate-300 mb-1">
          Description <span className="font-normal text-slate-500">(optional)</span>
        </label>
        <textarea
          value={form.description}
          onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
          className="w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
          rows={2}
          placeholder="Short description shown to the team"
        />
      </div>
      <div>
        <label className="block text-sm font-medium text-slate-300 mb-1">Trigger metric</label>
        <select
          value={form.trigger_metric}
          onChange={(e) =>
            setForm((p) => ({ ...p, trigger_metric: e.target.value as HeatTriggerMetric }))
          }
          className="w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
        >
          {(Object.entries(TRIGGER_METRIC_LABELS) as [HeatTriggerMetric, string][])
            // What the server offers this company (lib/sisu-heat-input.ts heatMetricsFor); an old heat keeps showing its own metric.
            .filter(([value]) => (isHeatMetric(value) && metrics.includes(value)) || value === form.trigger_metric)
            .map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ),
          )}
        </select>
      </div>
      <div>
        <label className="block text-sm font-medium text-slate-300 mb-1">
          {THRESHOLD_LABELS[form.trigger_metric]}
        </label>
        <input
          type="number"
          value={form.threshold}
          onChange={(e) => setForm((p) => ({ ...p, threshold: e.target.value }))}
          className="w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
          placeholder="e.g., 10"
          min="0"
          step={form.trigger_metric === 'close_rate' ? '0.1' : '1'}
        />
      </div>
    </div>
  )
}

function HeatStep2({
  form,
  setForm,
  canSetMoney,
  rewardTypes,
  prizeItems,
}: {
  form: HeatFormState
  setForm: React.Dispatch<React.SetStateAction<HeatFormState>>
  /** Only owners / admins may put money on a heat; others see recognition and prize only (the route enforces the same rule). */
  canSetMoney: boolean
  /** Reward types the server offers this person (`heatOptions.rewardTypes`); an edited heat keeps its own. */
  rewardTypes: HeatRewardType[]
  /** Prize store items to pick a prize from. */
  prizeItems: Array<{ id: string; name: string }>
}) {
  const types = rewardTypes.includes(form.reward_type) ? rewardTypes : [...rewardTypes, form.reward_type]
  return (
    <div className="space-y-4">
      <h3 className="font-semibold text-white">Step 2 — What is the reward?</h3>
      <div>
        <label className="block text-sm font-medium text-slate-300 mb-2">Reward type</label>
        <div className="flex gap-3">
          {types.map((rt) => (
            <button
              key={rt}
              type="button"
              onClick={() => setForm((p) => ({ ...p, reward_type: rt }))}
              className={`flex-1 py-2 px-3 rounded-lg border text-sm font-medium ${
                form.reward_type === rt
                  ? 'border-brand-600 bg-brand-500/10 text-brand-700'
                  : 'border-slate-800 text-slate-400 hover:border-slate-600'
              }`}
            >
              {REWARD_TYPE_LABELS[rt]}
            </button>
          ))}
        </div>
      </div>
      {!canSetMoney && (
        <p className="text-sm text-slate-300">Cash and gift-card rewards are set by an owner or admin.</p>
      )}
      {form.reward_type === 'prize' && (
        <div className="space-y-3">
          {prizeItems.length > 0 && (
            <div>
              <label htmlFor="heat-prize-pick" className="block text-sm font-medium text-slate-300 mb-1">Pick from the prize store</label>
              <select
                id="heat-prize-pick"
                value={prizeItems.some((i) => i.name === form.reward_note) ? form.reward_note : ''}
                onChange={(e) => setForm((p) => ({ ...p, reward_note: e.target.value }))}
                className="w-full min-h-[44px] px-4 py-2 border border-slate-700 rounded-ui bg-slate-950 text-white [color-scheme:dark]"
              >
                <option value="">Type a prize instead</option>
                {prizeItems.map((i) => (
                  <option key={i.id} value={i.name}>{i.name}</option>
                ))}
              </select>
            </div>
          )}
          <div>
            <label htmlFor="heat-prize-name" className="block text-sm font-medium text-slate-300 mb-1">Prize</label>
            <input
              id="heat-prize-name"
              type="text"
              maxLength={80}
              value={form.reward_note}
              onChange={(e) => setForm((p) => ({ ...p, reward_note: e.target.value }))}
              className="w-full px-4 py-2 border border-slate-700 rounded-ui bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
              placeholder="e.g., Company hat"
            />
            <p className="mt-1 text-sm text-slate-300">Winners show up in the prize store for the owner to approve and hand out. No money, no points.</p>
          </div>
        </div>
      )}
      {!rewardHasNoAmount(form.reward_type) && (
        <div>
          <label className="block text-sm font-medium text-slate-300 mb-1">
            Reward amount ($)
          </label>
          <input
            type="number"
            value={form.reward_amount}
            onChange={(e) => setForm((p) => ({ ...p, reward_amount: e.target.value }))}
            className="w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
            placeholder="e.g., 100"
            min="0"
            step="1"
          />
        </div>
      )}
      {form.reward_type !== 'prize' && <div>
        <label className="block text-sm font-medium text-slate-300 mb-1">
          Reward note <span className="font-normal text-slate-500">(optional)</span>
        </label>
        <input
          type="text"
          value={form.reward_note}
          onChange={(e) => setForm((p) => ({ ...p, reward_note: e.target.value }))}
          className="w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
          placeholder='e.g., "Amazon gift card via manager"'
        />
      </div>}
    </div>
  )
}

function HeatStep3({
  form,
  setForm,
}: {
  form: HeatFormState
  setForm: React.Dispatch<React.SetStateAction<HeatFormState>>
}) {
  const toggleRole = (role: string) => {
    setForm((p) => ({
      ...p,
      eligible_roles: p.eligible_roles.includes(role)
        ? p.eligible_roles.filter((r) => r !== role)
        : [...p.eligible_roles, role],
    }))
  }

  const setAllRoles = () => {
    setForm((p) => ({
      ...p,
      eligible_roles:
        p.eligible_roles.length === ELIGIBLE_ROLE_OPTIONS.length
          ? []
          : ELIGIBLE_ROLE_OPTIONS.map((o) => o.value),
    }))
  }

  return (
    <div className="space-y-4">
      <h3 className="font-semibold text-white">Step 3 — Who and when?</h3>
      <div>
        <label className="block text-sm font-medium text-slate-300 mb-2">
          Eligible roles{' '}
          <span className="font-normal text-slate-500">(empty = all roles eligible)</span>
        </label>
        <div className="space-y-2">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={form.eligible_roles.length === ELIGIBLE_ROLE_OPTIONS.length}
              onChange={setAllRoles}
              className="w-4 h-4 rounded border-slate-700 text-brand-700 bg-slate-950 [color-scheme:dark]"
            />
            <span className="text-sm font-medium text-slate-300">All Roles</span>
          </label>
          {ELIGIBLE_ROLE_OPTIONS.map((opt) => (
            <label key={opt.value} className="flex items-center gap-2 cursor-pointer ml-4">
              <input
                type="checkbox"
                checked={form.eligible_roles.includes(opt.value)}
                onChange={() => toggleRole(opt.value)}
                className="w-4 h-4 rounded border-slate-700 text-brand-700 bg-slate-950 [color-scheme:dark]"
              />
              <span className="text-sm text-slate-300">{opt.label}</span>
            </label>
          ))}
        </div>
      </div>
      <div>
        <label className="flex items-center gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={form.is_public}
            onChange={(e) => setForm((p) => ({ ...p, is_public: e.target.checked }))}
            className="w-4 h-4 rounded border-slate-700 text-brand-700 bg-slate-950 [color-scheme:dark]"
          />
          <div>
            <span className="text-sm font-medium text-slate-300">Visible on leaderboard</span>
            <p className="text-xs text-slate-400">Team members can see this Heat and their progress</p>
          </div>
        </label>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-slate-300 mb-1">Start date</label>
          <input
            type="date"
            value={form.starts_at}
            onChange={(e) => setForm((p) => ({ ...p, starts_at: e.target.value }))}
            className="w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-300 mb-1">End date</label>
          <input
            type="date"
            value={form.ends_at}
            onChange={(e) => setForm((p) => ({ ...p, ends_at: e.target.value }))}
            className="w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
          />
        </div>
      </div>
    </div>
  )
}

function HeatStep4({
  form,
}: {
  form: HeatFormState
}) {
  return (
    <div className="space-y-4">
      <h3 className="font-semibold text-white">Step 4 — Review + Publish</h3>
      <div className="bg-slate-950/60 rounded-lg p-4 space-y-3 text-sm">
        <div className="flex justify-between">
          <span className="text-slate-400">Name</span>
          <span className="font-medium text-white">{form.name || '—'}</span>
        </div>
        {form.description && (
          <div className="flex justify-between">
            <span className="text-slate-400">Description</span>
            <span className="font-medium text-white max-w-xs text-right">{form.description}</span>
          </div>
        )}
        <div className="flex justify-between">
          <span className="text-slate-400">Metric</span>
          <span className="font-medium text-white">
            {TRIGGER_METRIC_LABELS[form.trigger_metric]}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-slate-400">Threshold</span>
          <span className="font-medium text-white">{form.threshold || '—'}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-slate-400">Reward</span>
          <span className="font-medium text-white">
            {form.reward_type === 'recognition'
              ? 'Recognition Only'
              : form.reward_type === 'prize'
                ? rewardSummary(form)
                : `${form.reward_type === 'cash' ? 'Cash' : 'Gift Card'} — $${form.reward_amount || '0'}`}
          </span>
        </div>
        {form.reward_note && form.reward_type !== 'prize' && (
          <div className="flex justify-between">
            <span className="text-slate-400">Note</span>
            <span className="font-medium text-white">{form.reward_note}</span>
          </div>
        )}
        <div className="flex justify-between">
          <span className="text-slate-400">Eligible roles</span>
          <span className="font-medium text-white">
            {form.eligible_roles.length === 0
              ? 'All roles'
              : form.eligible_roles
                  .map((r) => ELIGIBLE_ROLE_OPTIONS.find((o) => o.value === r)?.label ?? r)
                  .join(', ')}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-slate-400">Leaderboard</span>
          <span className="font-medium text-white">{form.is_public ? 'Visible' : 'Hidden'}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-slate-400">Dates</span>
          <span className="font-medium text-white">
            {form.starts_at} → {form.ends_at}
          </span>
        </div>
      </div>
    </div>
  )
}

// ─── main component ───────────────────────────────────────────────────────────

interface Props {
  currentUserId: string
  initialTab?: 'heats' | 'cycles' | 'badges'
}

export default function AdminIncentivesClient({ currentUserId, initialTab = 'heats' }: Props) {
  const timeZone = useOrgTimeZone()
  const router = useRouter()
  const pathname = usePathname()
  const [activeTab, setActiveTab] = useState<'heats' | 'cycles' | 'badges'>(initialTab)

  // Hub nav uses ?tab=badges; soft navigation reuses this client instance without remounting.
  useEffect(() => {
    setActiveTab(initialTab)
  }, [initialTab])

  function selectTab(tab: 'heats' | 'cycles' | 'badges') {
    setActiveTab(tab)
    if (tab === 'badges') {
      router.replace(`${pathname}?tab=badges`, { scroll: false })
    } else {
      router.replace(pathname, { scroll: false })
    }
  }
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // data
  const [heats, setHeats] = useState<Array<Heat & { starts_on?: string | null; ends_on?: string | null }>>([])
  const [canSetMoneyReward, setCanSetMoneyReward] = useState(false)
  const [heatOptions, setHeatOptions] = useState<HeatOptionsState>({ metrics: [], rewardTypes: ['recognition'], prizeItems: [] })
  const [cycles, setCycles] = useState<IncentiveCycle[]>([])
  const [badges, setBadges] = useState<IncentiveBadge[]>([])
  const [users, setUsers] = useState<SimpleUser[]>([])

  // heat filter
  const [heatFilter, setHeatFilter] = useState<HeatStatus | 'all'>('all')

  // heat modal
  const [showHeatModal, setShowHeatModal] = useState(false)
  const [heatStep, setHeatStep] = useState(1)
  const [editingHeat, setEditingHeat] = useState<Heat | null>(null)
  const [heatForm, setHeatForm] = useState<HeatFormState>(defaultHeatForm(timeZone))
  const [heatSaving, setHeatSaving] = useState(false)

  // cycle modal
  const [showCycleModal, setShowCycleModal] = useState(false)
  const [cycleForm, setCycleForm] = useState<CycleFormState>(defaultCycleForm(timeZone))
  const [cycleSaving, setCycleSaving] = useState(false)

  // lock payout modal
  const [showPayoutModal, setShowPayoutModal] = useState(false)
  const [payoutCycle, setPayoutCycle] = useState<IncentiveCycle | null>(null)
  const [payoutAchievements, setPayoutAchievements] = useState<HeatAchievement[]>([])
  const [payoutLoading, setPayoutLoading] = useState(false)

  // badge modal
  const [showBadgeModal, setShowBadgeModal] = useState(false)
  const [editingBadge, setEditingBadge] = useState<IncentiveBadge | null>(null)
  const [badgeForm, setBadgeForm] = useState<BadgeFormState>(defaultBadgeForm())
  const [badgeSaving, setBadgeSaving] = useState(false)
  const [seedBadgesSaving, setSeedBadgesSaving] = useState(false)
  const [badgeImageUploading, setBadgeImageUploading] = useState(false)
  const [badgeImagePreview, setBadgeImagePreview] = useState<string | null>(null)

  // award badge modal
  const [showAwardModal, setShowAwardModal] = useState(false)
  const [awardBadge, setAwardBadge] = useState<IncentiveBadge | null>(null)
  const [awardUserId, setAwardUserId] = useState('')
  const [awardNote, setAwardNote] = useState('')
  const [awardSaving, setAwardSaving] = useState(false)

  // ── data loading ──────────────────────────────────────────────────────────

  const loadAll = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/admin/incentives')
      if (!res.ok) {
        const d = await res.json()
        setError(d.error || 'Failed to load Sisu')
        setLoading(false)
        return
      }
      const data = await res.json()
      setHeats(Array.isArray(data.heats) ? data.heats : [])
      setCanSetMoneyReward(data.heatOptions?.canSetMoneyReward === true)
      setHeatOptions({
        metrics: Array.isArray(data.heatOptions?.metrics) ? data.heatOptions.metrics : [],
        rewardTypes: Array.isArray(data.heatOptions?.rewardTypes) ? data.heatOptions.rewardTypes : data.heatOptions?.canSetMoneyReward === true ? ['cash', 'gift_card', 'recognition'] : ['recognition'],
        prizeItems: Array.isArray(data.heatOptions?.prizeItems) ? data.heatOptions.prizeItems : [],
      })
      setCycles(Array.isArray(data.cycles) ? data.cycles : [])
      setBadges(Array.isArray(data.badges) ? data.badges : [])
      setUsers(Array.isArray(data.users) ? data.users : [])
    } catch {
      setError('Failed to load Sisu')
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    loadAll()
  }, [loadAll])

  // ── Heat actions ─────────────────────────────────────────────────────────

  const openNewHeat = () => {
    setEditingHeat(null)
    setHeatForm(defaultHeatForm(timeZone, heatOptions.rewardTypes))
    setHeatStep(1)
    setShowHeatModal(true)
  }

  const openEditHeat = (s: Heat & { starts_on?: string | null; ends_on?: string | null }) => {
    setEditingHeat(s)
    setHeatForm({
      name: s.name,
      description: s.description ?? '',
      trigger_metric: s.trigger_metric,
      threshold: String(s.threshold),
      reward_type: s.reward_type,
      reward_amount: s.reward_amount != null ? String(s.reward_amount) : '',
      reward_note: s.reward_note ?? '',
      eligible_roles: s.eligible_roles ?? [],
      is_public: s.is_public,
      // Calendar days in the company's zone (from the server), never a UTC slice of the stored instant.
      starts_at: s.starts_on ?? s.starts_at.split('T')[0],
      ends_at: s.ends_on ?? s.ends_at.split('T')[0],
      status: s.status,
    })
    setHeatStep(1)
    setShowHeatModal(true)
  }

  const validateHeat = (): string | null => {
    if (!heatForm.name.trim()) return 'Name is required'
    if (!heatForm.threshold || isNaN(parseFloat(heatForm.threshold)))
      return 'Threshold is required'
    if (!rewardHasNoAmount(heatForm.reward_type) && !heatForm.reward_amount)
      return 'Reward amount is required'
    if (heatForm.reward_type === 'prize' && !heatForm.reward_note.trim()) return 'Name the prize'
    if (!heatForm.starts_at || !heatForm.ends_at) return 'Dates are required'
    if (heatForm.starts_at > heatForm.ends_at) return 'Start date must be before end date'
    return null
  }

  const saveHeat = async (publishNow: boolean) => {
    const err = validateHeat()
    if (err) {
      toast(err)
      return
    }
    setHeatSaving(true)
    const payload = {
      resource: 'heat_program',
      id: editingHeat?.id,
      name: heatForm.name,
      description: heatForm.description || null,
      trigger_metric: heatForm.trigger_metric,
      threshold: parseFloat(heatForm.threshold),
      reward_type: heatForm.reward_type,
      reward_amount:
        !rewardHasNoAmount(heatForm.reward_type) && heatForm.reward_amount
          ? parseFloat(heatForm.reward_amount)
          : null,
      reward_note: heatForm.reward_note || null,
      eligible_roles: heatForm.eligible_roles,
      is_public: heatForm.is_public,
      starts_at: heatForm.starts_at,
      ends_at: heatForm.ends_at,
      status: publishNow ? 'active' : editingHeat ? heatForm.status : 'draft',
      created_by: currentUserId,
    }
    if (
      publishNow &&
      editingHeat &&
      (editingHeat.status === 'cancelled' || editingHeat.status === 'completed')
    ) {
      toast.error('Cannot publish a cancelled or completed heat.')
      setHeatSaving(false)
      return
    }

    try {
      const res = await fetch('/api/admin/incentives', {
        method: editingHeat ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) {
        const d = await res.json()
        toast.error(d.error || 'Failed to save Heat')
        setHeatSaving(false)
        return
      }
      setShowHeatModal(false)
      setEditingHeat(null)
      setHeatForm(defaultHeatForm(timeZone))
      loadAll()
    } catch {
      toast.error('Failed to save Heat')
    }
    setHeatSaving(false)
  }

  const cancelHeat = async (id: string) => {
    if (!(await confirmDialog({ title: 'Cancel this Heat? This cannot be undone.', destructive: true }))) return
    try {
      const res = await fetch('/api/admin/incentives', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resource: 'heat_program', id, status: 'cancelled' }),
      })
      if (!res.ok) {
        const d = await res.json()
        toast.error(d.error || 'Failed to cancel Heat')
        return
      }
      loadAll()
    } catch {
      toast.error('Failed to cancel Heat')
    }
  }

  // ── Cycle actions ──────────────────────────────────────────────────────────

  const openNewCycle = () => {
    setCycleForm(defaultCycleForm(timeZone))
    setShowCycleModal(true)
  }

  const saveCycle = async () => {
    if (!cycleForm.label.trim()) {
      toast.error('Label is required')
      return
    }
    if (!cycleForm.starts_at || !cycleForm.ends_at) {
      toast.error('Dates are required')
      return
    }
    setCycleSaving(true)
    try {
      const res = await fetch('/api/admin/incentives', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resource: 'incentive_cycle', ...cycleForm }),
      })
      if (!res.ok) {
        const d = await res.json()
        toast.error(d.error || 'Failed to save cycle')
        setCycleSaving(false)
        return
      }
      setShowCycleModal(false)
      setCycleForm(defaultCycleForm(timeZone))
      loadAll()
    } catch {
      toast.error('Failed to save cycle')
    }
    setCycleSaving(false)
  }

  const openPayout = async (cycle: IncentiveCycle) => {
    setPayoutCycle(cycle)
    setPayoutLoading(true)
    setShowPayoutModal(true)
    try {
      const res = await fetch(
        `/api/admin/incentives?resource=payout_queue&cycle_id=${cycle.id}`,
      )
      if (res.ok) {
        const d = await res.json()
        setPayoutAchievements(d.achievements || [])
      }
    } catch {
      // ignore
    }
    setPayoutLoading(false)
  }

  const lockCycle = async (cycle: IncentiveCycle) => {
    if (!(await confirmDialog({ title: `Lock cycle "${cycle.label}"? This will finalize the payout queue.` }))) return
    try {
      const res = await fetch('/api/admin/incentives', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resource: 'incentive_cycle', id: cycle.id, lock: true }),
      })
      if (!res.ok) {
        const d = await res.json()
        toast.error(d.error || 'Failed to lock cycle')
        return
      }
      loadAll()
      if (payoutCycle?.id === cycle.id) openPayout({ ...cycle, locked_at: new Date().toISOString() })
    } catch {
      toast.error('Failed to lock cycle')
    }
  }

  // ── Badge actions ──────────────────────────────────────────────────────────

  const openNewBadge = () => {
    setEditingBadge(null)
    setBadgeForm(defaultBadgeForm())
    setBadgeImagePreview(null)
    setShowBadgeModal(true)
  }

  const openEditBadge = (b: IncentiveBadge) => {
    setEditingBadge(b)
    setBadgeForm({
      name: b.name,
      description: b.description ?? '',
      icon_key: b.icon_key,
      color_hex: b.color_hex,
      criteria_type: b.criteria_type,
      criteria_value: b.criteria_value != null ? String(b.criteria_value) : '',
      is_active: b.is_active,
    })
    setBadgeImagePreview(b.image_url ?? null)
    setShowBadgeModal(true)
  }

  const saveBadge = async () => {
    if (!badgeForm.name.trim()) {
      toast.error('Name is required')
      return
    }
    setBadgeSaving(true)
    const payload = {
      resource: 'incentive_badge',
      id: editingBadge?.id,
      name: badgeForm.name,
      description: badgeForm.description || null,
      icon_key: badgeForm.icon_key,
      color_hex: badgeForm.color_hex,
      criteria_type: badgeForm.criteria_type,
      criteria_value:
        CRITERIA_VALUE_REQUIRED.includes(badgeForm.criteria_type) && badgeForm.criteria_value
          ? parseFloat(badgeForm.criteria_value)
          : null,
      is_active: badgeForm.is_active,
    }
    try {
      const res = await fetch('/api/admin/incentives', {
        method: editingBadge ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) {
        const d = await res.json()
        toast.error(d.error || 'Failed to save badge')
        setBadgeSaving(false)
        return
      }
      setShowBadgeModal(false)
      setEditingBadge(null)
      setBadgeForm(defaultBadgeForm())
      loadAll()
    } catch {
      toast.error('Failed to save badge')
    }
    setBadgeSaving(false)
  }

  const uploadBadgeImage = async (badgeId: string, file: File) => {
    setBadgeImageUploading(true)
    const form = new FormData()
    form.append('file', file)
    try {
      const res = await fetch(`/api/admin/incentives/badges/${badgeId}/image`, {
        method: 'POST',
        body: form,
      })
      if (!res.ok) {
        const d = await res.json()
        toast.error(d.error || 'Image upload failed')
        return
      }
      const d = await res.json()
      setBadgeImagePreview(d.image_url as string)
      loadAll()
    } catch {
      toast.error('Image upload failed')
    } finally {
      setBadgeImageUploading(false)
    }
  }

  const removeBadgeImage = async (badgeId: string) => {
    if (!(await confirmDialog({ title: 'Remove this badge image?', destructive: true }))) return
    setBadgeImageUploading(true)
    try {
      const res = await fetch(`/api/admin/incentives/badges/${badgeId}/image`, { method: 'DELETE' })
      if (!res.ok) {
        const d = await res.json().catch(() => ({}))
        toast.error((d as { error?: string }).error || 'Failed to remove image')
        return
      }
      setBadgeImagePreview(null)
      loadAll()
    } catch {
      toast.error('Failed to remove image')
    } finally {
      setBadgeImageUploading(false)
    }
  }

  const toggleBadgeActive = async (badge: IncentiveBadge) => {
    try {
      await fetch('/api/admin/incentives', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resource: 'incentive_badge',
          id: badge.id,
          is_active: !badge.is_active,
        }),
      })
      loadAll()
    } catch {
      toast.error('Failed to update badge')
    }
  }

  const seedDefaultBadges = async () => {
    setSeedBadgesSaving(true)
    try {
      const res = await fetch('/api/admin/sisu/seed-badges', { method: 'POST' })
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: unknown }
        toast.error(typeof d.error === 'string' ? d.error : 'Failed to seed default badges')
        setSeedBadgesSaving(false)
        return
      }
      loadAll()
    } catch {
      toast.error('Failed to seed default badges')
    }
    setSeedBadgesSaving(false)
  }

  const openAward = (badge: IncentiveBadge) => {
    setAwardBadge(badge)
    setAwardUserId('')
    setAwardNote('')
    setShowAwardModal(true)
  }

  const awardBadgeToUser = async () => {
    if (!awardBadge || !awardUserId) {
      toast.error('Please select a user')
      return
    }
    setAwardSaving(true)
    try {
      const res = await fetch('/api/admin/incentives', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resource: 'user_badge',
          badge_id: awardBadge.id,
          user_id: awardUserId,
          awarded_by: currentUserId,
          note: awardNote || null,
        }),
      })
      if (!res.ok) {
        const d = await res.json()
        toast.error(d.error || 'Failed to award badge')
        setAwardSaving(false)
        return
      }
      setShowAwardModal(false)
      setAwardBadge(null)
      loadAll()
    } catch {
      toast.error('Failed to award badge')
    }
    setAwardSaving(false)
  }

  // ── render ────────────────────────────────────────────────────────────────

  const filteredHeats =
    heatFilter === 'all'
      ? heats
      : heatFilter === 'active'
        ? heats.filter(
            (s) => s.status === 'active' && new Date(s.ends_at).getTime() >= Date.now(),
          )
        : heatFilter === 'completed'
          ? heats.filter(
              (s) =>
                s.status === 'completed' ||
                (s.status === 'active' && new Date(s.ends_at).getTime() < Date.now()),
            )
          : heats.filter((s) => s.status === heatFilter)

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-brand-600" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="p-4 bg-red-500/10 text-red-300 border border-red-500/30 rounded-lg">
        {error}
      </div>
    )
  }

  return (
    <>
      {/* ── Tabs ── */}
      <div className="flex gap-1 border-b border-slate-800 mb-6">
        {([
          ['heats', `Heats (${heats.length})`],
          ['cycles', `Cycles (${cycles.length})`],
          ['badges', `Badges (${badges.length})`],
        ] as const).map(([tab, label]) => (
          <button
            key={tab}
            onClick={() => selectTab(tab)}
            className={`px-4 py-3 font-medium text-sm border-b-2 -mb-px ${
              activeTab === tab
                ? 'border-brand-600 text-brand-700'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* ═══════════════════════════ TAB: Heats ═══════════════════════════ */}
      {activeTab === 'heats' && (
        <div>
          <div className="flex items-center justify-between mb-4">
            {/* filter pills */}
            <div className="flex gap-2">
              {(['all', 'active', 'draft', 'completed'] as const).map((f) => (
                <button
                  key={f}
                  onClick={() => setHeatFilter(f)}
                  className={`px-3 py-1.5 rounded-full text-sm font-medium ${
                    heatFilter === f
                      ? 'bg-brand-700 text-white'
                      : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                  }`}
                >
                  {f.charAt(0).toUpperCase() + f.slice(1)}
                </button>
              ))}
            </div>
            <button
              onClick={openNewHeat}
              className="px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 font-medium text-sm"
            >
              + New Heat
            </button>
          </div>

          <div className="bg-slate-900 rounded-xl shadow-sm border border-slate-800 overflow-hidden">
            <table className="w-full">
              <thead className="bg-slate-950/60 border-b border-slate-800">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-400 uppercase">Name</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-400 uppercase">Metric</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-400 uppercase">Threshold</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-400 uppercase">Reward</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-400 uppercase">Dates</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-400 uppercase">Status</th>
                  <th className="px-6 py-3 text-right text-xs font-medium text-slate-400 uppercase">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {filteredHeats.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-800/50">
                    <td className="px-6 py-4">
                      <p className="font-medium text-white">{s.name}</p>
                      {s.description && (
                        <p className="text-xs text-slate-400 mt-0.5 line-clamp-1">{s.description}</p>
                      )}
                    </td>
                    <td className="px-6 py-4 text-sm text-slate-300">
                      {TRIGGER_METRIC_LABELS[s.trigger_metric]}
                    </td>
                    <td className="px-6 py-4 text-sm text-slate-300">{s.threshold}</td>
                    <td className="px-6 py-4 text-sm text-slate-300">
                      {rewardSummary(s)}
                    </td>
                    <td className="px-6 py-4 text-xs text-slate-400">
                      {s.starts_at.split('T')[0]} → {s.ends_at.split('T')[0]}
                    </td>
                    <td className="px-6 py-4">{statusBadge(s.status)}</td>
                    <td className="px-6 py-4 text-right">
                      <div className="flex items-center justify-end gap-2">
                        <button
                          onClick={() => openEditHeat(s)}
                          className="text-sm text-brand-700 hover:text-brand-900"
                        >
                          Edit
                        </button>
                        {s.status !== 'cancelled' && s.status !== 'completed' && (
                          <button
                            onClick={() => cancelHeat(s.id)}
                            className="text-sm text-red-500 hover:text-red-300"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {filteredHeats.length === 0 && (
              <div className="text-center py-12 text-slate-400">
                No Heats found{heatFilter !== 'all' ? ` with status "${heatFilter}"` : ''}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ═══════════════════════════ TAB: Cycles ════════════════════════════ */}
      {activeTab === 'cycles' && (
        <div>
          <div className="flex justify-end mb-4">
            <button
              onClick={openNewCycle}
              className="px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 font-medium text-sm"
            >
              + New Cycle
            </button>
          </div>

          <div className="bg-slate-900 rounded-xl shadow-sm border border-slate-800 overflow-hidden">
            <table className="w-full">
              <thead className="bg-slate-950/60 border-b border-slate-800">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-400 uppercase">Label</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-400 uppercase">Cadence</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-400 uppercase">Start</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-400 uppercase">End</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-400 uppercase">Status</th>
                  <th className="px-6 py-3 text-right text-xs font-medium text-slate-400 uppercase">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {cycles.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-800/50">
                    <td className="px-6 py-4 font-medium text-white">{c.label}</td>
                    <td className="px-6 py-4 text-sm text-slate-400 capitalize">{c.cadence}</td>
                    <td className="px-6 py-4 text-sm text-slate-400">{c.starts_at.split('T')[0]}</td>
                    <td className="px-6 py-4 text-sm text-slate-400">{c.ends_at.split('T')[0]}</td>
                    <td className="px-6 py-4">
                      {c.locked_at ? (
                        <span className="px-2 py-1 text-xs rounded-full font-medium bg-slate-800 text-slate-300">
                          Locked
                        </span>
                      ) : (
                        <span className="px-2 py-1 text-xs rounded-full font-medium bg-emerald-500/15 text-emerald-300">
                          Open
                        </span>
                      )}
                    </td>
                    <td className="px-6 py-4 text-right">
                      <div className="flex items-center justify-end gap-2">
                        {!c.locked_at && (
                          <button
                            onClick={() => lockCycle(c)}
                            className="text-sm text-amber-400 hover:text-amber-300"
                          >
                            Lock Cycle
                          </button>
                        )}
                        <button
                          onClick={() => openPayout(c)}
                          className="text-sm text-brand-700 hover:text-brand-900"
                        >
                          {c.locked_at ? 'View Payout' : 'Payout Queue'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {cycles.length === 0 && (
              <div className="text-center py-12 text-slate-400">No cycles created yet</div>
            )}
          </div>
        </div>
      )}

      {/* ═══════════════════════════ TAB: Badges ════════════════════════════ */}
      {activeTab === 'badges' && (
        <div>
          <div className="flex justify-end mb-4">
            <button
              onClick={openNewBadge}
              className="px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 font-medium text-sm"
            >
              + New Badge
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {badges.map((b) => (
              <div key={b.id} className={`bg-slate-900 rounded-xl shadow-sm border border-slate-800 p-5 ${!b.is_active ? 'opacity-60' : ''}`}>
                <div className="flex items-start gap-3 mb-3">
                  {/* icon / image preview */}
                  {b.image_url ? (
                    <div className="w-12 h-12 rounded-full overflow-hidden flex-shrink-0">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={b.image_url}
                        alt={b.name}
                        className="h-full w-full object-cover object-center"
                      />
                    </div>
                  ) : (
                    <div
                      className="w-12 h-12 rounded-full flex items-center justify-center text-white text-sm font-bold flex-shrink-0"
                      style={{ backgroundColor: b.color_hex }}
                    >
                      {b.icon_key.slice(0, 2).toUpperCase()}
                    </div>
                  )}
                  <div className="flex-1">
                    <p className="font-semibold text-white">{b.name}</p>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {BADGE_CRITERIA_LABELS[b.criteria_type]}
                      {b.criteria_value != null ? ` (${b.criteria_value})` : ''}
                    </p>
                  </div>
                  {/* active toggle */}
                  <button
                    type="button"
                    onClick={() => toggleBadgeActive(b)}
                    className={`relative inline-flex h-5 w-9 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                      b.is_active ? 'bg-brand-700' : 'bg-slate-800'
                    }`}
                    title={b.is_active ? 'Deactivate' : 'Activate'}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-slate-900 shadow transition-transform ${
                        b.is_active ? 'translate-x-4' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
                {b.description && (
                  <p className="text-sm text-slate-400 mb-3 line-clamp-2">{b.description}</p>
                )}
                <div className="flex gap-2 pt-3 border-t border-slate-800">
                  <button
                    onClick={() => openEditBadge(b)}
                    className="flex-1 py-1.5 text-sm text-brand-700 border border-brand-500/30 rounded-lg hover:bg-brand-500/10"
                  >
                    Edit
                  </button>
                  <button
                    onClick={() => openAward(b)}
                    className="flex-1 py-1.5 text-sm text-slate-300 border border-slate-800 rounded-lg hover:bg-slate-800/50"
                  >
                    Award Manually
                  </button>
                </div>
              </div>
            ))}
            {badges.length === 0 && (
              <div className="col-span-full text-center py-12 bg-slate-900 rounded-xl border border-slate-800 text-slate-400">
                <p>No badges created yet</p>
                <button
                  type="button"
                  disabled={seedBadgesSaving}
                  onClick={seedDefaultBadges}
                  className="mt-4 px-4 py-2 border border-slate-700 text-slate-300 rounded-lg hover:bg-slate-800/50 font-medium text-sm disabled:opacity-50"
                >
                  {seedBadgesSaving ? 'Seeding...' : 'Seed Default Badges'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ══════════════════════ MODAL: Heat wizard ══════════════════════════ */}
      {showHeatModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4">
          <div className="bg-slate-900 rounded-xl shadow-2xl shadow-black/50 border border-slate-700 max-w-lg w-full max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b border-slate-800 flex items-center justify-between">
              <h2 className="text-xl font-bold text-white">
                {editingHeat ? 'Edit Heat' : 'New Heat'}
              </h2>
              {/* step indicator */}
              <div className="flex gap-1.5">
                {[1, 2, 3, 4].map((n) => (
                  <div
                    key={n}
                    className={`w-2 h-2 rounded-full ${
                      n === heatStep ? 'bg-brand-700' : n < heatStep ? 'bg-brand-500/40' : 'bg-slate-800'
                    }`}
                  />
                ))}
              </div>
            </div>
            <div className="p-6">
              {heatStep === 1 && <HeatStep1 form={heatForm} setForm={setHeatForm} metrics={heatOptions.metrics} />}
              {heatStep === 2 && <HeatStep2 form={heatForm} setForm={setHeatForm} canSetMoney={canSetMoneyReward} rewardTypes={heatOptions.rewardTypes} prizeItems={heatOptions.prizeItems} />}
              {heatStep === 3 && <HeatStep3 form={heatForm} setForm={setHeatForm} />}
              {heatStep === 4 && <HeatStep4 form={heatForm} />}
            </div>
            <div className="p-6 border-t border-slate-800 flex items-center justify-between gap-3">
              <button
                onClick={() => {
                  if (heatStep === 1) {
                    setShowHeatModal(false)
                  } else {
                    setHeatStep((n) => n - 1)
                  }
                }}
                className="px-4 py-2 border border-slate-700 rounded-lg hover:bg-slate-800/50 text-slate-300"
              >
                {heatStep === 1 ? 'Cancel' : '← Back'}
              </button>
              <div className="flex gap-3">
                {heatStep < 4 && (
                  <button
                    onClick={() => setHeatStep((n) => n + 1)}
                    className="px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800"
                  >
                    Next →
                  </button>
                )}
                {heatStep === 4 && (
                  <>
                    <button
                      disabled={heatSaving}
                      onClick={() => saveHeat(false)}
                      className="px-4 py-2 border border-slate-700 rounded-lg hover:bg-slate-800/50 text-slate-300 disabled:opacity-50"
                    >
                      {heatSaving
                        ? 'Saving...'
                        : editingHeat?.status === 'active'
                          ? 'Save Changes'
                          : 'Save as Draft'}
                    </button>
                    <button
                      disabled={
                        heatSaving ||
                        editingHeat?.status === 'cancelled' ||
                        editingHeat?.status === 'completed'
                      }
                      onClick={() => saveHeat(true)}
                      className="px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-500 disabled:opacity-50"
                    >
                      {heatSaving ? 'Publishing...' : 'Publish Now'}
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ══════════════════════ MODAL: New Cycle ═════════════════════════════ */}
      {showCycleModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4">
          <div className="bg-slate-900 rounded-xl shadow-2xl shadow-black/50 border border-slate-700 max-w-md w-full">
            <div className="p-6 border-b border-slate-800">
              <h2 className="text-xl font-bold text-white">New Incentive Cycle</h2>
            </div>
            <div className="p-6 space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-300 mb-1">Cadence</label>
                <select
                  value={cycleForm.cadence}
                  onChange={(e) =>
                    setCycleForm((p) => ({ ...p, cadence: e.target.value as IncentiveCycleCadence }))
                  }
                  className="w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
                >
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-300 mb-1">Label</label>
                <input
                  type="text"
                  value={cycleForm.label}
                  onChange={(e) => setCycleForm((p) => ({ ...p, label: e.target.value }))}
                  className="w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
                  placeholder='e.g., "Week of 2026-06-08" or "June 2026"'
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-300 mb-1">Start date</label>
                  <input
                    type="date"
                    value={cycleForm.starts_at}
                    onChange={(e) => setCycleForm((p) => ({ ...p, starts_at: e.target.value }))}
                    className="w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-300 mb-1">End date</label>
                  <input
                    type="date"
                    value={cycleForm.ends_at}
                    onChange={(e) => setCycleForm((p) => ({ ...p, ends_at: e.target.value }))}
                    className="w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
                  />
                </div>
              </div>
            </div>
            <div className="p-6 border-t border-slate-800 flex justify-end gap-3">
              <button
                onClick={() => setShowCycleModal(false)}
                className="px-4 py-2 border border-slate-700 rounded-lg hover:bg-slate-800/50 text-slate-300"
              >
                Cancel
              </button>
              <button
                disabled={cycleSaving}
                onClick={saveCycle}
                className="px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 disabled:opacity-50"
              >
                {cycleSaving ? 'Saving...' : 'Create Cycle'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ══════════════════════ MODAL: Payout Queue ══════════════════════════ */}
      {showPayoutModal && payoutCycle && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4">
          <div className="bg-slate-900 rounded-xl shadow-2xl shadow-black/50 border border-slate-700 max-w-2xl w-full max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="text-xl font-bold text-white">
                  Payout Queue — {payoutCycle.label}
                </h2>
                <p className="text-sm text-slate-400 mt-1">
                  {payoutCycle.locked_at
                    ? `Locked ${new Date(payoutCycle.locked_at).toLocaleDateString()}`
                    : 'Not yet locked'}
                </p>
              </div>
              <div className="flex gap-2">
                {!payoutCycle.locked_at && (
                  <button
                    onClick={() => lockCycle(payoutCycle)}
                    className="px-3 py-2 text-sm bg-amber-500 text-white rounded-lg hover:bg-amber-600"
                  >
                    Lock Cycle
                  </button>
                )}
              </div>
            </div>
            <div className="p-6">
              {payoutLoading ? (
                <div className="flex justify-center py-8">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-brand-600" />
                </div>
              ) : payoutAchievements.filter((a) => a.qualified).length === 0 ? (
                <p className="text-center text-slate-400 py-8">No qualified winners for this cycle yet</p>
              ) : (
                <table className="w-full">
                  <thead className="bg-slate-950/60">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-medium text-slate-400 uppercase">User</th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-slate-400 uppercase">Heat</th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-slate-400 uppercase">Value</th>
                      <th className="px-4 py-3 text-right text-xs font-medium text-slate-400 uppercase">Payout</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {payoutAchievements
                      .filter((a) => a.qualified)
                      .map((a) => {
                        const user = users.find((u) => u.id === a.user_id)
                        const heat = heats.find((s) => s.id === a.spiff_program_id)
                        return (
                          <tr key={a.id}>
                            <td className="px-4 py-3 text-sm font-medium text-white">
                              {user?.full_name ?? a.user_id}
                            </td>
                            <td className="px-4 py-3 text-sm text-slate-300">
                              {heat?.name ?? a.spiff_program_id}
                            </td>
                            <td className="px-4 py-3 text-sm text-slate-400">{a.current_value}</td>
                            <td className="px-4 py-3 text-sm text-right font-semibold text-emerald-400">
                              {heatWinOnPayroll(a, heat) ? ON_PAYROLL_LABEL : a.payout_amount != null ? `$${a.payout_amount} — pay by hand` : '—'}
                            </td>
                          </tr>
                        )
                      })}
                  </tbody>
                </table>
              )}
            </div>
            <div className="p-6 border-t border-slate-800 flex justify-end">
              <button
                onClick={() => setShowPayoutModal(false)}
                className="px-4 py-2 border border-slate-700 rounded-lg hover:bg-slate-800/50 text-slate-300"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ══════════════════════ MODAL: Badge create/edit ═════════════════════ */}
      {showBadgeModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4">
          <div className="bg-slate-900 rounded-xl shadow-2xl shadow-black/50 border border-slate-700 max-w-md w-full max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b border-slate-800">
              <h2 className="text-xl font-bold text-white">
                {editingBadge ? 'Edit Badge' : 'New Badge'}
              </h2>
            </div>
            <div className="p-6 space-y-4">
              {/* preview */}
              <div className="flex items-center gap-3 p-3 bg-slate-950/60 rounded-lg">
                {badgeImagePreview ? (
                  <div className="w-12 h-12 rounded-full overflow-hidden flex-shrink-0">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={badgeImagePreview}
                      alt="Badge preview"
                      className="h-full w-full object-cover object-center"
                    />
                  </div>
                ) : (
                  <div
                    className="w-12 h-12 rounded-full flex items-center justify-center text-white text-sm font-bold flex-shrink-0"
                    style={{ backgroundColor: badgeForm.color_hex || '#F59E0B' }} // contrast-ok: the badge's own color, white letters on it
                  >
                    {badgeForm.icon_key.slice(0, 2).toUpperCase()}
                  </div>
                )}
                <div>
                  <p className="font-semibold text-white">{badgeForm.name || 'Badge name'}</p>
                  <p className="text-xs text-slate-400">Preview</p>
                </div>
              </div>

              {/* image upload — only available when editing an existing badge */}
              {editingBadge && (
                <div>
                  <label className="block text-sm font-medium text-slate-300 mb-1">
                    Badge image <span className="font-normal text-slate-500">(optional, replaces color circle)</span>
                  </label>
                  <div className="flex items-center gap-2">
                    <label className={`cursor-pointer inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-700 text-sm text-slate-300 hover:bg-slate-800/50 transition ${badgeImageUploading ? 'opacity-50 pointer-events-none' : ''}`}>
                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                      </svg>
                      {badgeImageUploading ? 'Uploading…' : 'Upload image'}
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/gif"
                        className="sr-only"
                        disabled={badgeImageUploading}
                        onChange={(e) => {
                          const file = e.target.files?.[0]
                          if (file) void uploadBadgeImage(editingBadge.id, file)
                          e.target.value = ''
                        }}
                      />
                    </label>
                    {badgeImagePreview && (
                      <button
                        type="button"
                        onClick={() => void removeBadgeImage(editingBadge.id)}
                        disabled={badgeImageUploading}
                        className="text-sm text-red-500 hover:text-red-300 disabled:opacity-50"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  {!badgeImagePreview && (
                    <p className="mt-1 text-xs text-slate-500">JPEG, PNG, WebP or GIF · max 10 MB</p>
                  )}
                </div>
              )}
              {!editingBadge && (
                <p className="text-xs text-slate-500 bg-slate-950/60 rounded-lg px-3 py-2">
                  Save the badge first, then you can upload a custom image.
                </p>
              )}
              <div>
                <label className="block text-sm font-medium text-slate-300 mb-1">Name</label>
                <input
                  type="text"
                  value={badgeForm.name}
                  onChange={(e) => setBadgeForm((p) => ({ ...p, name: e.target.value }))}
                  className="w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
                  placeholder="e.g., Inspection All-Star"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-300 mb-1">
                  Description <span className="font-normal text-slate-500">(optional)</span>
                </label>
                <textarea
                  value={badgeForm.description}
                  onChange={(e) => setBadgeForm((p) => ({ ...p, description: e.target.value }))}
                  className="w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
                  rows={2}
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-300 mb-1">Icon key</label>
                  <input
                    type="text"
                    value={badgeForm.icon_key}
                    onChange={(e) => setBadgeForm((p) => ({ ...p, icon_key: e.target.value }))}
                    className="w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
                    placeholder="star"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-300 mb-1">Color</label>
                  <div className="flex gap-2">
                    <input
                      type="color"
                      value={badgeForm.color_hex}
                      onChange={(e) => setBadgeForm((p) => ({ ...p, color_hex: e.target.value }))}
                      className="h-10 w-12 border border-slate-700 rounded-lg cursor-pointer bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
                    />
                    <input
                      type="text"
                      value={badgeForm.color_hex}
                      onChange={(e) => setBadgeForm((p) => ({ ...p, color_hex: e.target.value }))}
                      className="flex-1 px-3 py-2 border border-slate-700 rounded-lg text-sm font-mono bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
                      placeholder="#F59E0B"
                    />
                  </div>
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-300 mb-1">Criteria type</label>
                <select
                  value={badgeForm.criteria_type}
                  onChange={(e) =>
                    setBadgeForm((p) => ({ ...p, criteria_type: e.target.value as BadgeCriteriaType }))
                  }
                  className="w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
                >
                  {(Object.entries(BADGE_CRITERIA_LABELS) as [BadgeCriteriaType, string][]).map(
                    ([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ),
                  )}
                </select>
              </div>
              {CRITERIA_VALUE_REQUIRED.includes(badgeForm.criteria_type) && (
                <div>
                  <label className="block text-sm font-medium text-slate-300 mb-1">
                    Criteria value
                  </label>
                  <input
                    type="number"
                    value={badgeForm.criteria_value}
                    onChange={(e) =>
                      setBadgeForm((p) => ({ ...p, criteria_value: e.target.value }))
                    }
                    className="w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
                    placeholder="e.g., 50"
                    min="0"
                  />
                </div>
              )}
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={badgeForm.is_active}
                  onChange={(e) => setBadgeForm((p) => ({ ...p, is_active: e.target.checked }))}
                  className="w-4 h-4 rounded border-slate-700 text-brand-700 bg-slate-950 [color-scheme:dark]"
                />
                <span className="text-sm text-slate-300">Active</span>
              </label>
            </div>
            <div className="p-6 border-t border-slate-800 flex justify-end gap-3">
              <button
                onClick={() => setShowBadgeModal(false)}
                className="px-4 py-2 border border-slate-700 rounded-lg hover:bg-slate-800/50 text-slate-300"
              >
                Cancel
              </button>
              <button
                disabled={badgeSaving}
                onClick={saveBadge}
                className="px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 disabled:opacity-50"
              >
                {badgeSaving ? 'Saving...' : editingBadge ? 'Update Badge' : 'Create Badge'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ══════════════════════ MODAL: Award badge ═══════════════════════════ */}
      {showAwardModal && awardBadge && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4">
          <div className="bg-slate-900 rounded-xl shadow-2xl shadow-black/50 border border-slate-700 max-w-sm w-full max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b border-slate-800">
              <h2 className="text-xl font-bold text-white">Award Badge Manually</h2>
              <p className="text-sm text-slate-400 mt-1">{awardBadge.name}</p>
            </div>
            <div className="p-6 space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-300 mb-1">Select user</label>
                <select
                  value={awardUserId}
                  onChange={(e) => setAwardUserId(e.target.value)}
                  className="w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
                >
                  <option value="">Select a team member...</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.full_name} ({u.role})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-300 mb-1">
                  Note <span className="font-normal text-slate-500">(optional)</span>
                </label>
                <input
                  type="text"
                  value={awardNote}
                  onChange={(e) => setAwardNote(e.target.value)}
                  className="w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white placeholder:text-slate-500 [color-scheme:dark]"
                  placeholder="Why are you awarding this?"
                />
              </div>
            </div>
            <div className="p-6 border-t border-slate-800 flex justify-end gap-3">
              <button
                onClick={() => setShowAwardModal(false)}
                className="px-4 py-2 border border-slate-700 rounded-lg hover:bg-slate-800/50 text-slate-300"
              >
                Cancel
              </button>
              <button
                disabled={!awardUserId || awardSaving}
                onClick={awardBadgeToUser}
                className="px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 disabled:opacity-50"
              >
                {awardSaving ? 'Awarding...' : 'Award Badge'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
