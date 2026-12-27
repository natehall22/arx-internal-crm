'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { StatTiles } from '@/components/ui/stat-tiles'
import { getEasternPaceFactor } from '@/lib/eastern-datetime'

type AccountabilityRow = {
  user_id: string
  full_name: string | null
  role: string | null
  doors_knocked: number
  inspections_set: number
  // goal fields — present when goals have been set for this rep
  doors_goal: number | null
  inspections_goal: number | null
  sales_goal: number | null
  doors_pct: number | null
  inspections_pct: number | null
  on_pace_doors: boolean | null
  on_pace_inspections: boolean | null
}

type TeamSummary = {
  total_reps: number
  on_pace_doors: number
  on_pace_inspections: number
  reps_with_door_goal: number
  reps_with_insp_goal: number
  needs_attention: number
  close_to_goal: number
}

type SortKey = 'full_name' | 'role' | 'doors_knocked' | 'inspections_set' | 'doors_pct' | 'inspections_pct'
type SortDirection = 'asc' | 'desc'

type GateTone = {
  label: string
  className: string
  barClassName: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isAccountabilityRow(value: unknown): value is AccountabilityRow {
  return (
    isRecord(value) &&
    typeof value.user_id === 'string' &&
    (typeof value.full_name === 'string' || value.full_name === null) &&
    (typeof value.role === 'string' || value.role === null) &&
    typeof value.doors_knocked === 'number' &&
    typeof value.inspections_set === 'number'
    // goal fields are optional — don't require them in the validator
  )
}

function isTeamSummary(value: unknown): value is TeamSummary {
  return (
    isRecord(value) &&
    typeof value.total_reps === 'number' &&
    typeof value.needs_attention === 'number' &&
    typeof value.close_to_goal === 'number'
  )
}

function displayRole(role: string | null): string {
  if (!role) return 'Unassigned'
  return role.replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
}

function getDoorTone(value: number): GateTone {
  if (value >= 400) {
    return {
      label: 'On track',
      className: 'text-green-800',
      barClassName: 'bg-green-600',
    }
  }

  if (value >= 200) {
    return {
      label: 'Building',
      className: 'text-amber-800',
      barClassName: 'bg-amber-500',
    }
  }

  return {
    label: 'Behind',
    className: 'text-red-800',
    barClassName: 'bg-red-500',
  }
}

function getInspectionTone(value: number): GateTone {
  if (value >= 4) {
    return {
      label: 'Hit',
      className: 'text-green-800',
      barClassName: 'bg-green-600',
    }
  }

  if (value >= 2) {
    return {
      label: 'Close',
      className: 'text-amber-800',
      barClassName: 'bg-amber-500',
    }
  }

  return {
    label: 'Behind',
    className: 'text-red-800',
    barClassName: 'bg-red-500',
  }
}

function recomputeRowGoalMetrics(
  row: AccountabilityRow,
  field: 'doors' | 'inspections',
  newGoal: number | null,
): AccountabilityRow {
  const updated: AccountabilityRow = {
    ...row,
    [`${field}_goal`]: newGoal,
  } as AccountabilityRow

  const doorsPct = updated.doors_goal
    ? Math.round((updated.doors_knocked / updated.doors_goal) * 100)
    : null
  const inspectionsPct = updated.inspections_goal
    ? Math.round((updated.inspections_set / updated.inspections_goal) * 100)
    : null
  const paceThreshold = Math.round(getEasternPaceFactor() * 100)

  return {
    ...updated,
    doors_pct: doorsPct,
    inspections_pct: inspectionsPct,
    on_pace_doors: doorsPct !== null ? doorsPct >= paceThreshold : null,
    on_pace_inspections: inspectionsPct !== null ? inspectionsPct >= paceThreshold : null,
  }
}

function recomputeTeamSummary(rows: AccountabilityRow[]): TeamSummary {
  const withDoorGoal = rows.filter((r) => r.doors_pct !== null)
  const withInspGoal = rows.filter((r) => r.inspections_pct !== null)

  return {
    total_reps: rows.length,
    on_pace_doors: withDoorGoal.filter((r) => r.on_pace_doors).length,
    on_pace_inspections: withInspGoal.filter((r) => r.on_pace_inspections).length,
    reps_with_door_goal: withDoorGoal.length,
    reps_with_insp_goal: withInspGoal.length,
    needs_attention: rows.filter(
      (r) => r.on_pace_doors === false || r.on_pace_inspections === false,
    ).length,
    close_to_goal: rows.filter(
      (r) =>
        (r.doors_pct !== null && r.doors_pct >= 80 && r.doors_pct < 100) ||
        (r.inspections_pct !== null && r.inspections_pct >= 80 && r.inspections_pct < 100),
    ).length,
  }
}

function compareRows(a: AccountabilityRow, b: AccountabilityRow, key: SortKey): number {
  if (key === 'doors_knocked' || key === 'inspections_set') return a[key] - b[key]
  if (key === 'doors_pct') return (a.doors_pct ?? -1) - (b.doors_pct ?? -1)
  if (key === 'inspections_pct') return (a.inspections_pct ?? -1) - (b.inspections_pct ?? -1)
  const left = key === 'role' ? displayRole(a.role) : a.full_name ?? ''
  const right = key === 'role' ? displayRole(b.role) : b.full_name ?? ''
  return left.localeCompare(right)
}

function isCloseToGoalRow(row: AccountabilityRow): boolean {
  return (
    (row.doors_pct !== null && row.doors_pct >= 80 && row.doors_pct < 100) ||
    (row.inspections_pct !== null && row.inspections_pct >= 80 && row.inspections_pct < 100)
  )
}

function isNeedsAttentionRow(row: AccountabilityRow): boolean {
  return row.on_pace_doors === false || row.on_pace_inspections === false
}

function closeToGoalLines(row: AccountabilityRow): string[] {
  const lines: string[] = []
  if (
    row.doors_pct !== null &&
    row.doors_pct >= 80 &&
    row.doors_pct < 100 &&
    row.doors_goal != null
  ) {
    const remaining = Math.max(0, row.doors_goal - row.doors_knocked)
    lines.push(`${remaining} more door${remaining === 1 ? '' : 's'}`)
  }
  if (
    row.inspections_pct !== null &&
    row.inspections_pct >= 80 &&
    row.inspections_pct < 100 &&
    row.inspections_goal != null
  ) {
    const remaining = Math.max(0, row.inspections_goal - row.inspections_set)
    lines.push(`${remaining} more inspection${remaining === 1 ? '' : 's'}`)
  }
  return lines
}

function behindPaceLines(row: AccountabilityRow): string[] {
  const lines: string[] = []
  if (row.on_pace_doors === false) {
    if (row.doors_goal != null && row.doors_pct != null) {
      lines.push(`Doors ${row.doors_knocked}/${row.doors_goal} (${row.doors_pct}%)`)
    } else {
      lines.push(`Doors ${row.doors_knocked}`)
    }
  }
  if (row.on_pace_inspections === false) {
    if (row.inspections_goal != null && row.inspections_pct != null) {
      lines.push(`Insp ${row.inspections_set}/${row.inspections_goal} (${row.inspections_pct}%)`)
    } else {
      lines.push(`Insp ${row.inspections_set}`)
    }
  }
  return lines
}

function CoachingCalloutCard({
  name,
  lines,
  accent,
}: {
  name: string
  lines: string[]
  accent: 'amber' | 'red'
}) {
  const borderClass = accent === 'amber' ? 'border-amber-300' : 'border-red-300'
  const metricClass = accent === 'amber' ? 'text-amber-800' : 'text-red-800'

  return (
    <div
      className={`inline-flex shrink-0 flex-col rounded-card border bg-surface px-3 py-2 ${borderClass}`}
    >
      <p className="whitespace-nowrap text-sm font-semibold text-ink max-sm:max-w-[60vw] max-sm:whitespace-normal">{name}</p>
      {lines.map((line) => (
        <p key={line} className={`whitespace-nowrap text-xs font-medium ${metricClass}`}>
          {line}
        </p>
      ))}
    </div>
  )
}

function AtRiskCallouts({ rows }: { rows: AccountabilityRow[] }) {
  const pushThemRows = rows.filter(isCloseToGoalRow)
  const needsAttentionRows = rows.filter(isNeedsAttentionRow)

  if (pushThemRows.length === 0 && needsAttentionRows.length === 0) return null

  return (
    <div className="space-y-4">
      {pushThemRows.length > 0 && (
        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-amber-800">
            Push them over — one message closes this
          </p>
          <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
            {pushThemRows.map((row) => (
              <CoachingCalloutCard
                key={row.user_id}
                name={row.full_name ?? 'Unnamed rep'}
                lines={closeToGoalLines(row)}
                accent="amber"
              />
            ))}
          </div>
        </div>
      )}

      {needsAttentionRows.length > 0 && (
        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-red-800">
            Behind pace mid-week
          </p>
          <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
            {needsAttentionRows.map((row) => (
              <CoachingCalloutCard
                key={row.user_id}
                name={row.full_name ?? 'Unnamed rep'}
                lines={behindPaceLines(row)}
                accent="red"
              />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function GoalCell({
  userId,
  field,
  value,
  onSaved,
}: {
  userId: string
  field: 'doors' | 'inspections'
  value: number | null
  onSaved: (userId: string, field: 'doors' | 'inspections', newValue: number | null) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value != null ? String(value) : '')
  const [saving, setSaving] = useState(false)

  async function save() {
    const parsed = draft.trim() === '' ? null : parseInt(draft, 10)
    if (parsed !== null && isNaN(parsed)) { setEditing(false); return }
    setSaving(true)
    const res = await fetch('/api/admin/sisu/goals', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        user_id: userId,
        [`weekly_${field}_target`]: parsed,
      }),
    })
    setSaving(false)
    setEditing(false)
    if (!res.ok) {
      console.error('[GoalCell] Failed to save goal:', res.status)
      return
    }
    onSaved(userId, field, parsed)
  }

  if (editing) {
    return (
      <input
        type="number"
        min={0}
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => { if (e.key === 'Enter') void save(); if (e.key === 'Escape') setEditing(false) }}
        disabled={saving}
        className="w-20 rounded border border-brand-600 bg-surface px-2 py-1 text-xs text-ink focus:outline-none max-sm:min-h-tap max-sm:text-base"
      />
    )
  }

  return (
    <button
      type="button"
      onClick={() => { setDraft(value != null ? String(value) : ''); setEditing(true) }}
      className="group flex items-center gap-1 text-xs text-ink hover:underline max-sm:min-h-tap max-sm:min-w-tap max-sm:text-sm"
      title="Click to set goal"
    >
      <span className={value != null ? 'font-semibold' : 'text-ink-muted italic'}>
        {value != null ? value : 'Set goal'}
      </span>
      <svg className="h-3 w-3 opacity-0 group-hover:opacity-60 transition-opacity max-sm:opacity-60" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
      </svg>
    </button>
  )
}

function GateBar({
  value,
  target,
  tone,
}: {
  value: number
  target: number
  tone: GateTone
}) {
  const width = Math.min(100, Math.round((value / target) * 100))

  return (
    <div className="min-w-[150px] max-sm:min-w-0">
      <div className="mb-1 flex items-center justify-between gap-3 text-xs">
        <span className={`font-semibold ${tone.className}`}>{value}/{target}</span>
        <span className={tone.className}>{tone.label}</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-gray-200"> {/* ui-ok: a progress bar, not a pill */}
        <div
          className={`h-full rounded-full transition-all ${tone.barClassName}`}
          style={{ width: `${width}%` }}
        />
      </div>
    </div>
  )
}

function SortHeader({
  label,
  sortKey,
  activeKey,
  direction,
  onSort,
}: {
  label: string
  sortKey: SortKey
  activeKey: SortKey
  direction: SortDirection
  onSort: (key: SortKey) => void
}) {
  const active = activeKey === sortKey

  return (
    <button
      type="button"
      onClick={() => onSort(sortKey)}
      className="inline-flex items-center gap-1 text-left text-xs font-semibold uppercase tracking-wide text-ink-muted transition hover:text-ink max-sm:min-h-tap max-sm:shrink-0 max-sm:rounded-full max-sm:border max-sm:border-surface-line max-sm:bg-surface max-sm:px-3"
    >
      <span>{label}</span>
      {active && <span className="text-brand-700">{direction === 'asc' ? '↑' : '↓'}</span>}
    </button>
  )
}

export default function AccountabilityClient() {
  const [rows, setRows] = useState<AccountabilityRow[]>([])
  const [summary, setSummary] = useState<TeamSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [sortKey, setSortKey] = useState<SortKey>('inspections_set')
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc')
  const [syncing, setSyncing] = useState(false)
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null)

  const loadRows = useCallback(async (showLoading: boolean) => {
    if (showLoading) setLoading(true)
    setError(null)

    try {
      const response = await fetch('/api/admin/sisu/accountability')
      if (!response.ok) {
        const payload: unknown = await response.json().catch(() => null)
        const message =
          payload &&
          typeof payload === 'object' &&
          'error' in payload &&
          typeof (payload as { error?: unknown }).error === 'string'
            ? (payload as { error: string }).error
            : 'Unable to load accountability data'
        throw new Error(message)
      }
      const payload: unknown = await response.json()

      if (!isRecord(payload) || !Array.isArray(payload.accountability)) {
        throw new Error('Unexpected accountability response')
      }

      setRows(payload.accountability.filter(isAccountabilityRow))
      if (isTeamSummary(payload.summary)) setSummary(payload.summary)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Accountability data unavailable')
      setRows([])
      setSummary(null)
    } finally {
      if (showLoading) setLoading(false)
    }
  }, [])

  useEffect(() => {
    // Render immediately (loading skeleton), then load in background
    void loadRows(true)

    const intervalId = window.setInterval(() => {
      void loadRows(false)
    }, 5 * 60 * 1000)

    return () => window.clearInterval(intervalId)
  }, [loadRows])

  async function handleSyncNow() {
    setSyncing(true)
    await loadRows(false)
    setLastSyncedAt(new Date())
    setSyncing(false)
  }

  function formatLastSynced(date: Date): string {
    const diffMs = Date.now() - date.getTime()
    const diffMins = Math.floor(diffMs / 60_000)
    if (diffMins < 1) return 'just now'
    if (diffMins === 1) return '1 minute ago'
    return `${diffMins} minutes ago`
  }

  const sortedRows = useMemo(() => {
    return [...rows].sort((a, b) => {
      const result = compareRows(a, b, sortKey)
      return sortDirection === 'asc' ? result : -result
    })
  }, [rows, sortDirection, sortKey])

  function handleGoalSaved(userId: string, field: 'doors' | 'inspections', newValue: number | null) {
    setRows((prev) => {
      const next = prev.map((r) =>
        r.user_id === userId ? recomputeRowGoalMetrics(r, field, newValue) : r,
      )
      setSummary(recomputeTeamSummary(next))
      return next
    })
  }

  function handleSort(key: SortKey) {
    if (key === sortKey) {
      setSortDirection((current) => (current === 'asc' ? 'desc' : 'asc'))
      return
    }

    setSortKey(key)
    setSortDirection(key === 'full_name' || key === 'role' ? 'asc' : 'desc')
  }

  return (
    <div className="space-y-6 text-ink max-sm:space-y-3">
      <div className="flex flex-col gap-4 max-sm:flex-row max-sm:items-center max-sm:justify-between max-sm:gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-ui-title text-ink">Manager Accountability</h2>
          <p className="mt-2 max-w-2xl text-sm text-ink-muted max-sm:hidden">
            Current-week setter activity, door gates, and inspection gates.
          </p>
          {lastSyncedAt && (
            <p className="mt-1 text-xs text-ink-muted">
              Last synced: {formatLastSynced(lastSyncedAt)}
            </p>
          )}
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => { void handleSyncNow() }}
            disabled={syncing}
            className="inline-flex items-center gap-2 rounded-lg border border-surface-line bg-surface px-3 py-2 text-xs font-semibold text-ink transition hover:bg-inset disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300 max-sm:min-h-tap max-sm:text-sm"
          >
            {syncing ? (
              <>
                <svg className="h-3 w-3 animate-spin" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                  />
                </svg>
                Syncing…
              </>
            ) : (
              'Sync Now'
            )}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}


      {summary && (
        <StatTiles
          phoneRow
          className="sm:grid-cols-3"
          tiles={[
            { label: 'Needs Attention', value: summary.needs_attention, hint: 'behind pace', tone: summary.needs_attention > 0 ? 'bad' : 'neutral', phoneOrder: -1 },
            { label: 'Close to Goal', value: summary.close_to_goal, hint: '80–99% there — push them', tone: summary.close_to_goal > 0 ? 'warn' : 'neutral' },
            { label: 'On Pace (Doors)', value: `${summary.on_pace_doors}/${summary.reps_with_door_goal}`, hint: 'reps with goal set' },
          ]}
        />
      )}

      {!loading && !error && <AtRiskCallouts rows={sortedRows} />}

      <div className="overflow-hidden rounded-card border border-surface-line bg-surface shadow-card">
        <div className="overflow-x-auto">
          <table className="min-w-[980px] w-full divide-y divide-surface-line max-sm:block max-sm:min-w-0">
            <thead className="bg-inset max-sm:block">
              <tr className="max-sm:flex max-sm:gap-2 max-sm:overflow-x-auto max-sm:px-3 max-sm:py-2">
                <th className="px-4 py-3 text-left max-sm:shrink-0 max-sm:p-0">
                  <SortHeader label="Rep" sortKey="full_name" activeKey={sortKey} direction={sortDirection} onSort={handleSort} />
                </th>
                <th className="px-4 py-3 text-left max-sm:shrink-0 max-sm:p-0">
                  <SortHeader label="Role" sortKey="role" activeKey={sortKey} direction={sortDirection} onSort={handleSort} />
                </th>
                <th className="px-4 py-3 text-left max-sm:shrink-0 max-sm:p-0">
                  <SortHeader label="Field Doors This Week" sortKey="doors_knocked" activeKey={sortKey} direction={sortDirection} onSort={handleSort} />
                </th>
                <th className="px-4 py-3 text-left max-sm:shrink-0 max-sm:p-0">
                  <SortHeader label="Inspections Set" sortKey="inspections_set" activeKey={sortKey} direction={sortDirection} onSort={handleSort} />
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-ink-muted max-sm:hidden">Door Goal</th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-ink-muted max-sm:shrink-0 max-sm:p-0">
                  <SortHeader label="Door %" sortKey="doors_pct" activeKey={sortKey} direction={sortDirection} onSort={handleSort} />
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-ink-muted max-sm:hidden">Insp Goal</th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-ink-muted max-sm:shrink-0 max-sm:p-0">
                  <SortHeader label="Insp %" sortKey="inspections_pct" activeKey={sortKey} direction={sortDirection} onSort={handleSort} />
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-line max-sm:block">
              {loading ? (
                [0, 1, 2, 3].map((item) => (
                  <tr key={item} className="max-sm:block">
                    <td colSpan={8} className="px-4 py-4 max-sm:block">
                      <div className="h-12 animate-pulse rounded-lg bg-gray-200" />
                    </td>
                  </tr>
                ))
              ) : sortedRows.length === 0 && !error ? (
                <tr className="max-sm:block">
                  <td colSpan={8} className="px-4 py-10 text-center text-sm text-ink-muted max-sm:block">
                    No setter activity to show yet.
                  </td>
                </tr>
              ) : (
                sortedRows.map((row) => {
                  const doorTone = getDoorTone(row.doors_knocked)
                  const inspectionTone = getInspectionTone(row.inspections_set)

                  return (
                    <tr key={row.user_id} className="align-middle transition hover:bg-inset max-sm:grid max-sm:grid-cols-2 max-sm:gap-x-4 max-sm:px-3 max-sm:py-2">
                      <td className="px-4 py-4 text-sm font-semibold text-ink max-sm:col-span-2 max-sm:p-0">
                        {row.full_name ?? 'Unnamed rep'}
                      </td>
                      <td className="px-4 py-4 text-sm text-ink max-sm:col-span-2 max-sm:p-0 max-sm:text-ink-muted">{displayRole(row.role)}</td>
                      <td className="px-4 py-4 text-sm font-semibold text-ink max-sm:hidden">{row.doors_knocked}</td>
                      <td className="px-4 py-4 text-sm font-semibold text-ink max-sm:hidden">{row.inspections_set}</td>
                      <td className="px-4 py-4 max-sm:order-last max-sm:flex max-sm:items-center max-sm:gap-2 max-sm:p-0">
                        <span className="text-sm text-ink-muted sm:hidden">Door goal</span>
                        <GoalCell userId={row.user_id} field="doors" value={row.doors_goal} onSaved={handleGoalSaved} />
                      </td>
                      <td className="px-4 py-4 max-sm:col-span-2 max-sm:px-0 max-sm:py-1">
                        <p className="text-xs text-ink-muted sm:hidden">Doors</p>
                        <GateBar value={row.doors_knocked} target={row.doors_goal ?? 400} tone={doorTone} />
                      </td>
                      <td className="px-4 py-4 max-sm:order-last max-sm:flex max-sm:items-center max-sm:gap-2 max-sm:p-0">
                        <span className="text-sm text-ink-muted sm:hidden">Insp goal</span>
                        <GoalCell userId={row.user_id} field="inspections" value={row.inspections_goal} onSaved={handleGoalSaved} />
                      </td>
                      <td className="px-4 py-4 max-sm:col-span-2 max-sm:px-0 max-sm:py-1">
                        <p className="text-xs text-ink-muted sm:hidden">Inspections</p>
                        <GateBar value={row.inspections_set} target={row.inspections_goal ?? 4} tone={inspectionTone} />
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
