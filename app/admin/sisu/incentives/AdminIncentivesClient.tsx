'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { heatWinOnPayroll, ON_PAYROLL_LABEL } from '@/lib/sisu-cash'
import type {
  Heat,
  HeatAchievement,
  IncentiveCycle,
  IncentiveBadge,
  HeatStatus,
  IncentiveCycleCadence,
  BadgeCriteriaType,
} from '@/lib/types/incentive'
import { toast } from '@/components/ui/toast'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { useOrgTimeZone } from '@/hooks/useOrgFeatures'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { EmptyState } from '@/components/ui/empty-state'
import { FileDropZone } from '@/components/ui/file-drop-zone'
import { Field, Input, Select, Textarea } from '@/components/ui/field'
import { PHONE_CARDS, PHONE_FIELDS, TABLET_CARDS } from '@/components/ui/phone-cards'
import { Segmented } from '@/components/ui/segmented'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/cn'
import { formatDate } from '@/lib/format'
import { getRoleDisplayName } from '@/lib/permissions'
import { heatDay } from '@/lib/sisu-heat-input'
import type { UserRole } from '@/lib/types/database'

import { showSisuCounts } from '../SisuHubNav'
import { HeatStep1, HeatStep2, HeatStep3, HeatStep4 } from './HeatSteps'
import {
  BADGE_CRITERIA_LABELS,
  CRITERIA_VALUE_REQUIRED,
  TRIGGER_METRIC_LABELS,
  defaultBadgeForm,
  defaultCycleForm,
  defaultHeatForm,
  rewardHasNoAmount,
  rewardSummary,
  type BadgeFormState,
  type CycleFormState,
  type HeatFormState,
  type HeatOptionsState,
  type SimpleUser,
} from './labels'

const BOX = 'rounded-card border border-surface-line bg-surface shadow-card'
const TH = 'px-4 py-3 text-left text-ui-sm font-semibold text-ink'
const TD = 'h-14 px-4 py-3 text-ui-sm text-ink max-sm:h-auto'
/** A heat's cell: the heats rows are cards up to iPad widths (TABLET_CARDS). */
const HEAT_TD = cn(TD, 'max-[1100px]:h-auto')
/** These dialogs close by their own buttons only, so a stray tap or Escape never loses what was typed. */
const STAYS_OPEN = {
  onEscapeKeyDown: (e: Event) => e.preventDefault(),
  onInteractOutside: (e: Event) => e.preventDefault(),
}

const STATUS_TONE = { draft: 'neutral', active: 'success', completed: 'info', cancelled: 'danger' } as const

function statusBadge(status: HeatStatus) {
  return <Badge tone={STATUS_TONE[status]}>{status.charAt(0).toUpperCase() + status.slice(1)}</Badge>
}

/**
 * The day a cycle starts or ends. A cycle is saved as the day that was picked, which the database keeps as midnight UTC:
 * that IS the day (in the company's zone it would read one day early). Any other instant is read in the company's zone.
 */
function cycleDay(iso: string, timeZone: string): string {
  return /^\d{4}-\d{2}-\d{2}([T ]00:00:00(\.0+)?(Z|\+00(:?00)?))?$/.test(iso) ? iso.slice(0, 10) : heatDay(iso, timeZone)
}

/** A badge's picture, or its own color with the first two letters of its icon key. */
function BadgeDot({ image, name, color, iconKey }: { image: string | null; name: string; color: string; iconKey: string }) {
  if (image) {
    return (
      <div className="h-12 w-12 shrink-0 overflow-hidden rounded-full">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={image} alt={name} className="h-full w-full object-cover object-center" />
      </div>
    )
  }
  return (
    <div
      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-sm font-bold text-white"
      style={{ backgroundColor: color }} // contrast-ok: the badge's own color, white letters on it
    >
      {iconKey.slice(0, 2).toUpperCase()}
    </div>
  )
}

// ─── main component ───────────────────────────────────────────────────────────

interface Props {
  currentUserId: string
  initialTab?: 'heats' | 'cycles' | 'badges'
}

export default function AdminIncentivesClient({ currentUserId, initialTab: tab = 'heats' }: Props) {
  const timeZone = useOrgTimeZone()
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
  const [payoutFailed, setPayoutFailed] = useState(false)
  /** Which payout question is the open one: an answer to any other is thrown away. */
  const payoutAsk = useRef(0)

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

  // The tab row above (the Sisu layout) shows how many there are.
  useEffect(() => {
    if (loading || error) return
    showSisuCounts({ heats: heats.length, cycles: cycles.length, badges: badges.length })
    return () => showSisuCounts(null)
  }, [loading, error, heats.length, cycles.length, badges.length])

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
      starts_at: s.starts_on ?? heatDay(s.starts_at, timeZone),
      ends_at: s.ends_on ?? heatDay(s.ends_at, timeZone),
      status: s.status,
    })
    setHeatStep(1)
    setShowHeatModal(true)
  }

  const validateHeat = (): string | null => {
    if (!heatForm.name.trim()) return 'Name is required'
    if (!heatForm.threshold || isNaN(parseFloat(heatForm.threshold)))
      return 'Goal is required'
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
    const ask = ++payoutAsk.current
    setPayoutCycle(cycle)
    setPayoutAchievements([]) // never the last cycle's winners under this one's name
    setPayoutFailed(false)
    setPayoutLoading(true)
    setShowPayoutModal(true)
    let winners: HeatAchievement[] | null = null
    try {
      const res = await fetch(
        `/api/admin/incentives?resource=payout_queue&cycle_id=${cycle.id}`,
      )
      if (res.ok) winners = (await res.json()).achievements || []
    } catch {
      // said below
    }
    if (ask !== payoutAsk.current) return
    if (winners) setPayoutAchievements(winners)
    setPayoutFailed(!winners)
    setPayoutLoading(false)
  }

  const closePayout = () => {
    payoutAsk.current++
    setShowPayoutModal(false)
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
      <div role="status" aria-label="Loading Sisu" className="space-y-3">
        <Skeleton className="h-11 w-72 max-w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }

  if (error) {
    return <div role="alert" className="rounded-card border border-red-300 bg-red-50 p-4 text-ui-base font-medium text-red-900">{error}</div>
  }

  return (
    <div className={PHONE_FIELDS}>
      {/* ═══════════════════════════ TAB: Heats ═══════════════════════════ */}
      {tab === 'heats' && <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Segmented
            label="Show heats"
            className="max-sm:w-full max-sm:[&_button]:flex-auto max-sm:[&_button]:px-2"
            value={heatFilter}
            onChange={setHeatFilter}
            items={(['all', 'active', 'draft', 'completed'] as const).map((f) => ({ value: f, label: f.charAt(0).toUpperCase() + f.slice(1) }))}
          />
          <Button onClick={openNewHeat} className="max-sm:w-full">+ New Heat</Button>
        </div>

        {filteredHeats.length === 0 ? (
          <EmptyState title={`No Heats found${heatFilter !== 'all' ? ` with status "${heatFilter}"` : ''}`} />
        ) : (
          <div className={cn(BOX, 'overflow-x-auto')}>
            <table className={cn('w-full', TABLET_CARDS)}>
              <thead className="border-b border-surface-line">
                <tr>
                  {['Name', 'What counts', 'Goal', 'Reward', 'Dates', 'Status'].map((h) => <th key={h} className={TH}>{h}</th>)}
                  <th className={cn(TH, 'text-right')}>Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-line">
                {filteredHeats.map((s) => (
                  <tr key={s.id}>
                    <td className={HEAT_TD}>
                      <p className="break-words text-ui-base font-semibold text-ink">{s.name}</p>
                      {s.description && (
                        <p className="mt-0.5 line-clamp-1 text-ui-sm text-ink-muted">{s.description}</p>
                      )}
                    </td>
                    <td data-label="What counts" className={HEAT_TD}>{TRIGGER_METRIC_LABELS[s.trigger_metric]}</td>
                    <td data-label="Goal" className={cn(HEAT_TD, 'tabular-nums')}>{s.threshold}</td>
                    <td data-label="Reward" className={cn(HEAT_TD, 'tabular-nums')}>{rewardSummary(s)}</td>
                    <td data-label="Dates" className={HEAT_TD}>
                      <span>{formatDate(s.starts_on ?? heatDay(s.starts_at, timeZone))} to {formatDate(s.ends_on ?? heatDay(s.ends_at, timeZone))}</span>
                    </td>
                    <td data-label="Status" className={HEAT_TD}>{statusBadge(s.status)}</td>
                    <td className={cn(HEAT_TD, 'text-right')}>
                      <div className="flex items-center justify-end gap-2 max-[1100px]:pt-2">
                        <Button variant="secondary" size="sm" onClick={() => openEditHeat(s)}>Edit</Button>
                        {s.status !== 'cancelled' && s.status !== 'completed' && (
                          <Button variant="ghost" size="sm" className="text-red-800" onClick={() => cancelHeat(s.id)}>Cancel</Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>}

      {/* ═══════════════════════════ TAB: Cycles ════════════════════════════ */}
      {tab === 'cycles' && <div className="space-y-4">
        <div className="flex justify-end">
          <Button onClick={openNewCycle} className="max-sm:w-full">+ New Cycle</Button>
        </div>

        {cycles.length === 0 ? (
          <EmptyState title="No cycles created yet" />
        ) : (
          <div className={cn(BOX, 'overflow-x-auto')}>
            <table className={cn('w-full', PHONE_CARDS)}>
              <thead className="border-b border-surface-line">
                <tr>
                  {['Label', 'How often', 'Start', 'End', 'Status'].map((h) => <th key={h} className={TH}>{h}</th>)}
                  <th className={cn(TH, 'text-right')}>Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-line">
                {cycles.map((c) => (
                  <tr key={c.id}>
                    <td className={cn(TD, 'break-words text-ui-base font-semibold')}>{c.label}</td>
                    <td data-label="How often" className={TD}><span className="capitalize">{c.cadence}</span></td>
                    <td data-label="Start" className={TD}>{formatDate(cycleDay(c.starts_at, timeZone))}</td>
                    <td data-label="End" className={TD}>{formatDate(cycleDay(c.ends_at, timeZone))}</td>
                    <td data-label="Status" className={TD}>
                      {c.locked_at ? <Badge tone="neutral">Locked</Badge> : <Badge tone="success">Open</Badge>}
                    </td>
                    <td className={cn(TD, 'text-right')}>
                      <div className="flex flex-wrap items-center justify-end gap-2 max-sm:pt-2">
                        {!c.locked_at && (
                          <Button variant="ghost" size="sm" onClick={() => lockCycle(c)}>Lock Cycle</Button>
                        )}
                        <Button variant="secondary" size="sm" onClick={() => openPayout(c)}>
                          {c.locked_at ? 'View Payout' : 'Payout Queue'}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>}

      {/* ═══════════════════════════ TAB: Badges ════════════════════════════ */}
      {tab === 'badges' && <div className="space-y-4">
        <div className="flex justify-end">
          <Button onClick={openNewBadge} className="max-sm:w-full">+ New Badge</Button>
        </div>

        {badges.length === 0 ? (
          <EmptyState
            title="No badges created yet"
            action={<Button variant="secondary" disabled={seedBadgesSaving} onClick={seedDefaultBadges}>{seedBadgesSaving ? 'Seeding...' : 'Seed Default Badges'}</Button>}
          />
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {badges.map((b) => (
              <div key={b.id} data-tint="none" className={cn(BOX, 'flex flex-col p-4')}>
                <div className="mb-3 flex items-start gap-3">
                  <BadgeDot image={b.image_url} name={b.name} color={b.color_hex} iconKey={b.icon_key} />
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-ui-base font-semibold text-ink">{b.name}</p>
                    <p className="mt-0.5 text-ui-sm text-ink-muted">
                      {BADGE_CRITERIA_LABELS[b.criteria_type]}
                      {b.criteria_value != null ? ` (${b.criteria_value})` : ''}
                    </p>
                    {!b.is_active && <Badge tone="neutral" className="mt-1">Off</Badge>}
                  </div>
                  {/* active toggle */}
                  <button
                    type="button"
                    onClick={() => toggleBadgeActive(b)}
                    aria-pressed={b.is_active}
                    className="inline-flex min-h-tap min-w-tap shrink-0 items-center justify-center rounded-ui focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    title={b.is_active ? 'Deactivate' : 'Activate'}
                  >
                    <span className={cn('relative inline-flex h-6 w-11 rounded-full border border-gray-500 transition-colors', b.is_active ? 'bg-accent-soft' : 'bg-gray-200')}>
                      <span className={cn('absolute top-0.5 h-[18px] w-[18px] rounded-full transition-transform', b.is_active ? 'translate-x-[22px] bg-[rgb(var(--p-t-ink,44_44_42))]' : 'translate-x-0.5 bg-[rgb(var(--p-t-gray-600,75_85_99))]')} />
                    </span>
                  </button>
                </div>
                {b.description && (
                  <p className="mb-3 line-clamp-2 text-ui-sm text-ink-muted">{b.description}</p>
                )}
                <div className="mt-auto flex gap-2 border-t border-surface-line pt-3">
                  <Button variant="secondary" size="sm" className="flex-1" onClick={() => openEditBadge(b)}>Edit</Button>
                  <Button variant="secondary" size="sm" className="flex-1" onClick={() => openAward(b)}>Award Manually</Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>}

      {/* ══════════════════════ MODAL: Heat wizard ══════════════════════════ */}
      <Dialog open={showHeatModal}>
        <DialogContent {...STAYS_OPEN} title={editingHeat ? 'Edit Heat' : 'New Heat'} className={PHONE_FIELDS}>
          {/* step indicator */}
          <div aria-hidden="true" className="flex gap-1.5">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className={cn('h-1.5 flex-1 rounded-full', n <= heatStep ? 'bg-[rgb(var(--p-t-ink,44_44_42))]' : 'bg-gray-300')} />
            ))}
          </div>
          {heatStep === 1 && <HeatStep1 form={heatForm} setForm={setHeatForm} metrics={heatOptions.metrics} />}
          {heatStep === 2 && <HeatStep2 form={heatForm} setForm={setHeatForm} canSetMoney={canSetMoneyReward} rewardTypes={heatOptions.rewardTypes} prizeItems={heatOptions.prizeItems} />}
          {heatStep === 3 && <HeatStep3 form={heatForm} setForm={setHeatForm} />}
          {heatStep === 4 && <HeatStep4 form={heatForm} />}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-surface-line pt-3">
            <Button
              variant="secondary"
              onClick={() => {
                if (heatStep === 1) {
                  setShowHeatModal(false)
                } else {
                  setHeatStep((n) => n - 1)
                }
              }}
            >
              {heatStep === 1 ? 'Cancel' : '← Back'}
            </Button>
            <div className="flex flex-wrap justify-end gap-2">
              {heatStep < 4 && (
                <Button onClick={() => setHeatStep((n) => n + 1)}>Next →</Button>
              )}
              {heatStep === 4 && (
                <>
                  <Button variant="secondary" disabled={heatSaving} onClick={() => saveHeat(false)}>
                    {heatSaving
                      ? 'Saving...'
                      : editingHeat?.status === 'active'
                        ? 'Save Changes'
                        : 'Save as Draft'}
                  </Button>
                  <Button
                    disabled={
                      heatSaving ||
                      editingHeat?.status === 'cancelled' ||
                      editingHeat?.status === 'completed'
                    }
                    onClick={() => saveHeat(true)}
                  >
                    {heatSaving ? 'Publishing...' : 'Publish Now'}
                  </Button>
                </>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ══════════════════════ MODAL: New Cycle ═════════════════════════════ */}
      <Dialog open={showCycleModal}>
        <DialogContent {...STAYS_OPEN} title="New Incentive Cycle" className={PHONE_FIELDS}>
          <Field label="How often">
            {(f) => (
              <Select {...f} value={cycleForm.cadence} onChange={(e) => setCycleForm((p) => ({ ...p, cadence: e.target.value as IncentiveCycleCadence }))}>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
              </Select>
            )}
          </Field>
          <Field label="Label">
            {(f) => <Input {...f} type="text" value={cycleForm.label} onChange={(e) => setCycleForm((p) => ({ ...p, label: e.target.value }))} placeholder='e.g., "Week of 2026-06-08" or "June 2026"' />}
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Start date">
              {(f) => <Input {...f} type="date" value={cycleForm.starts_at} onChange={(e) => setCycleForm((p) => ({ ...p, starts_at: e.target.value }))} />}
            </Field>
            <Field label="End date">
              {(f) => <Input {...f} type="date" value={cycleForm.ends_at} onChange={(e) => setCycleForm((p) => ({ ...p, ends_at: e.target.value }))} />}
            </Field>
          </div>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setShowCycleModal(false)}>Cancel</Button>
            <Button disabled={cycleSaving} onClick={saveCycle}>{cycleSaving ? 'Saving...' : 'Create Cycle'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ══════════════════════ MODAL: Payout Queue ══════════════════════════ */}
      <Dialog open={showPayoutModal && !!payoutCycle}>
        {payoutCycle && (
          <DialogContent
            {...STAYS_OPEN}
            title={`Payout queue: ${payoutCycle.label}`}
            description={payoutCycle.locked_at ? `Locked ${formatDate(heatDay(payoutCycle.locked_at, timeZone))}` : 'Not yet locked'}
            className={cn('sm:max-w-2xl', PHONE_FIELDS)}
          >
            {payoutLoading ? (
              <div role="status" aria-label="Loading winners"><Skeleton className="h-24 w-full" /></div>
            ) : payoutFailed ? (
              <div role="alert" className="flex flex-col items-center gap-3 py-8 text-center">
                <p className="text-ui-base font-semibold text-ink">Could not load</p>
                <Button variant="secondary" onClick={() => openPayout(payoutCycle)}>Try again</Button>
              </div>
            ) : payoutAchievements.filter((a) => a.qualified).length === 0 ? (
              <p className="py-8 text-center text-ui-base text-ink">No qualified winners for this cycle yet</p>
            ) : (
              <table className={cn('w-full', PHONE_CARDS)}>
                <thead className="border-b border-surface-line">
                  <tr>
                    {['User', 'Heat', 'Value'].map((h) => <th key={h} className={cn(TH, 'px-2')}>{h}</th>)}
                    <th className={cn(TH, 'px-2 text-right')}>Payout</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-line">
                  {payoutAchievements
                    .filter((a) => a.qualified)
                    .map((a) => {
                      const user = users.find((u) => u.id === a.user_id)
                      const heat = heats.find((s) => s.id === a.spiff_program_id)
                      return (
                        <tr key={a.id}>
                          <td className={cn(TD, 'break-words px-2 font-semibold')}>{user?.full_name ?? a.user_id}</td>
                          <td data-label="Heat" className={cn(TD, 'px-2')}>{heat?.name ?? a.spiff_program_id}</td>
                          <td data-label="Value" className={cn(TD, 'px-2 tabular-nums')}>{a.current_value}</td>
                          <td data-label="Payout" className={cn(TD, 'px-2 text-right font-semibold tabular-nums')}>
                            {heatWinOnPayroll(a, heat) ? ON_PAYROLL_LABEL : a.payout_amount != null ? `$${a.payout_amount} — pay by hand` : '—'}
                          </td>
                        </tr>
                      )
                    })}
                </tbody>
              </table>
            )}
            <DialogFooter>
              <Button variant="secondary" onClick={closePayout}>Close</Button>
              {!payoutCycle.locked_at && (
                <Button onClick={() => lockCycle(payoutCycle)}>Lock Cycle</Button>
              )}
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>

      {/* ══════════════════════ MODAL: Badge create/edit ═════════════════════ */}
      <Dialog open={showBadgeModal}>
        <DialogContent {...STAYS_OPEN} title={editingBadge ? 'Edit Badge' : 'New Badge'} className={PHONE_FIELDS}>
          {/* preview */}
          <div className="flex items-center gap-3 rounded-box bg-inset p-3">
            <BadgeDot image={badgeImagePreview} name="Badge preview" color={badgeForm.color_hex || '#F59E0B'} iconKey={badgeForm.icon_key} />
            <div className="min-w-0">
              <p className="break-words text-ui-base font-semibold text-ink">{badgeForm.name || 'Badge name'}</p>
              <p className="text-ui-sm text-ink-muted">Preview</p>
            </div>
          </div>

          {/* image upload — only available when editing an existing badge */}
          {editingBadge && (
            <div>
              <p className="mb-1.5 text-ui-sm font-semibold text-ink">
                Badge image <span className="font-normal text-ink-muted">(optional, replaces color circle)</span>
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <FileDropZone
                  compact
                  multiple={false}
                  className="min-w-0 flex-1"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  label={badgeImageUploading ? 'Uploading…' : 'Drop the picture here, or tap to upload'}
                  disabled={badgeImageUploading}
                  onFiles={(f) => { if (f[0]) void uploadBadgeImage(editingBadge.id, f[0]) }}
                />
                {badgeImagePreview && (
                  <Button variant="ghost" className="text-red-800" onClick={() => void removeBadgeImage(editingBadge.id)} disabled={badgeImageUploading}>
                    Remove
                  </Button>
                )}
              </div>
              <p className="mt-1 text-ui-sm text-ink-muted">JPEG, PNG, WebP or GIF · max 10 MB</p>
            </div>
          )}
          {!editingBadge && (
            <p className="rounded-box bg-inset px-3 py-2 text-ui-sm text-ink">Save the badge first, then you can upload a custom image.</p>
          )}
          <Field label="Name">
            {(f) => <Input {...f} type="text" value={badgeForm.name} onChange={(e) => setBadgeForm((p) => ({ ...p, name: e.target.value }))} placeholder="e.g., Inspection All-Star" />}
          </Field>
          <Field label="Description (optional)">
            {(f) => <Textarea {...f} value={badgeForm.description} onChange={(e) => setBadgeForm((p) => ({ ...p, description: e.target.value }))} rows={2} />}
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Icon name">
              {(f) => <Input {...f} type="text" value={badgeForm.icon_key} onChange={(e) => setBadgeForm((p) => ({ ...p, icon_key: e.target.value }))} placeholder="star" />}
            </Field>
            <Field label="Color">
              {(f) => (
                <div className="flex gap-2">
                  <input
                    type="color"
                    aria-label="Pick a color"
                    value={badgeForm.color_hex}
                    onChange={(e) => setBadgeForm((p) => ({ ...p, color_hex: e.target.value }))}
                    className="h-11 w-12 shrink-0 cursor-pointer rounded-ui border border-surface-line bg-surface p-1"
                  />
                  <Input {...f} type="text" value={badgeForm.color_hex} onChange={(e) => setBadgeForm((p) => ({ ...p, color_hex: e.target.value }))} className="min-w-0 flex-1 font-mono" placeholder="#F59E0B" />
                </div>
              )}
            </Field>
          </div>
          <Field label="Given for">
            {(f) => (
              <Select {...f} value={badgeForm.criteria_type} onChange={(e) => setBadgeForm((p) => ({ ...p, criteria_type: e.target.value as BadgeCriteriaType }))}>
                {(Object.entries(BADGE_CRITERIA_LABELS) as [BadgeCriteriaType, string][]).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </Select>
            )}
          </Field>
          {CRITERIA_VALUE_REQUIRED.includes(badgeForm.criteria_type) && (
            <Field label="Criteria value">
              {(f) => <Input {...f} type="number" value={badgeForm.criteria_value} onChange={(e) => setBadgeForm((p) => ({ ...p, criteria_value: e.target.value }))} placeholder="e.g., 50" min="0" />}
            </Field>
          )}
          <label className="flex min-h-tap cursor-pointer items-center gap-3">
            <Checkbox checked={badgeForm.is_active} onChange={(e) => setBadgeForm((p) => ({ ...p, is_active: e.target.checked }))} />
            <span className="text-ui-base text-ink">Active</span>
          </label>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setShowBadgeModal(false)}>Cancel</Button>
            <Button disabled={badgeSaving} onClick={saveBadge}>
              {badgeSaving ? 'Saving...' : editingBadge ? 'Update Badge' : 'Create Badge'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ══════════════════════ MODAL: Award badge ═══════════════════════════ */}
      <Dialog open={showAwardModal && !!awardBadge}>
        {awardBadge && (
          <DialogContent {...STAYS_OPEN} title="Award Badge Manually" description={awardBadge.name} className={cn('sm:max-w-sm', PHONE_FIELDS)}>
            <Field label="Select user">
              {(f) => (
                <Select {...f} value={awardUserId} onChange={(e) => setAwardUserId(e.target.value)}>
                  <option value="">Select a team member...</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.full_name} ({getRoleDisplayName(u.role as UserRole)})
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Note (optional)">
              {(f) => <Input {...f} type="text" value={awardNote} onChange={(e) => setAwardNote(e.target.value)} placeholder="Why are you awarding this?" />}
            </Field>
            <DialogFooter>
              <Button variant="secondary" onClick={() => setShowAwardModal(false)}>Cancel</Button>
              <Button disabled={!awardUserId || awardSaving} onClick={awardBadgeToUser}>{awardSaving ? 'Awarding...' : 'Award Badge'}</Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </div>
  )
}
