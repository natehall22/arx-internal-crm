'use client'

import { useState, useMemo, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import Nav from '@/components/Nav'
import SettingsBackLink from '@/components/admin/SettingsBackLink'
import Link from 'next/link'
import { formatParticipantRoleLabel } from '@/lib/payroll-format'
import InspectionCommissionRateCard from './InspectionCommissionRateCard'
import { useOrgFeatures } from '@/hooks/useOrgFeatures'
import { bonusLinkLabel } from '@/lib/bonus-programs'
import type { OrgFeatures } from '@/lib/org-features'

type PayrollRow = {
  job_number: string
  customer_name?: string | null
  sale_date: string | null
  address_text: string
  user_name: string
  participant_role: string
  comp_plan_name: string | null
  plan_type: string | null
  commission_comp_base: number | null
  pool_cap: number | null
  raw_commission: number
  scaled_commission: number
  pool_cap_enforced: boolean
  effective_rate_pct: number
  unsupported_plan: boolean
  note: string | null
}

/** Single shared role-label map, so the export preview and the rep statement agree. */
const formatParticipantRole = formatParticipantRoleLabel

function defaultDateRange() {
  const now = new Date()
  const y = now.getFullYear()
  const m = now.getMonth()
  const from = `${y}-${String(m + 1).padStart(2, '0')}-01`
  const last = new Date(y, m + 1, 0).getDate()
  const to = `${y}-${String(m + 1).padStart(2, '0')}-${String(last).padStart(2, '0')}`
  return { from, to }
}

export default function AdminPayrollPage({ features: serverFeatures = null, teamPay = false }: { features?: OrgFeatures | null; /** The viewer has direct-report statements to open. */ teamPay?: boolean } = {}) {
  const features = useOrgFeatures(serverFeatures)
  const router = useRouter()
  const defaults = useMemo(() => defaultDateRange(), [])
  const [from, setFrom] = useState(defaults.from)
  const [to, setTo] = useState(defaults.to)
  const [rows, setRows] = useState<PayrollRow[]>([])
  const [rowCount, setRowCount] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [skippedOpportunityIds, setSkippedOpportunityIds] = useState<string[]>([])
  const [selfGenConflictJobIds, setSelfGenConflictJobIds] = useState<string[]>([])
  const [pendingBonusCount, setPendingBonusCount] = useState<number | null>(null)

  // Pending bonus lines (setter ramp floor top-ups, manual)
  // waiting for approval. Surfaced here so payroll doesn't have to detour into
  // Sisu Hub to know a rep's bonus status before a period locks. Best-effort:
  // if this 403s (e.g. a regional approver without the endpoint's exact role
  // match) or fails, we just hide the badge rather than blocking the page.
  useEffect(() => {
    let cancelled = false
    fetch('/api/admin/payroll/bonus-lines?status=pending_approval')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return
        const count = Array.isArray(data.bonus_lines) ? data.bonus_lines.length : null
        setPendingBonusCount(count)
      })
      .catch(() => {
        if (!cancelled) setPendingBonusCount(null)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const load = async () => {
    setLoading(true)
    setError('')
    setSkippedOpportunityIds([])
    setSelfGenConflictJobIds([])
    try {
      const res = await fetch(`/api/admin/payroll/export?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)
      if (res.status === 401) {
        router.push('/login')
        return
      }
      if (res.status === 403) {
        setError('You do not have access to payroll export.')
        setRows([])
        return
      }
      if (!res.ok) {
        const j = await res.json().catch(() => ({}))
        setError((j as { error?: string }).error || 'Failed to load')
        setRows([])
        return
      }
      const data = await res.json()
      setRows(data.rows || [])
      setRowCount(data.rowCount ?? 0)
      setSkippedOpportunityIds(data.warnings?.sitsSkippedForMissingTimestamp ?? [])
      setSelfGenConflictJobIds(data.warnings?.selfGenSetterConflictJobIds ?? [])
    } catch (e) {
      setError('Failed to load payroll data')
      setRows([])
    } finally {
      setLoading(false)
    }
  }

  const downloadCsv = () => {
    window.location.href = `/api/admin/payroll/export?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&format=csv`
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <Nav />
      <div className="max-w-7xl mx-auto px-4 py-8">
        <SettingsBackLink />

        <div className="bg-white rounded-xl shadow-sm border p-6 sm:p-8">
          <h1 className="look-h1 text-ui-title text-ink">Payroll &amp; commission export</h1>
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm font-medium">
            <Link href="/admin/payroll/periods" className="text-brand-700 hover:text-brand-900">
              Pay periods &amp; lock →
            </Link>
            <Link href="/admin/payroll/statements" className="text-brand-700 hover:text-brand-900">
              Consultant statements →
            </Link>
            {teamPay && (
              <Link href="/commissions/team" className="text-brand-700 hover:text-brand-900">
                Team pay statements →
              </Link>
            )}
            <Link href="/admin/payroll/weekly" className="text-brand-700 hover:text-brand-900">
              Weekly eligibility worksheet →
            </Link>
            <Link
              href="/admin/bonuses"
              className="inline-flex items-center gap-1.5 text-brand-700 hover:text-brand-900"
            >
              {bonusLinkLabel(features)} →
              {pendingBonusCount != null && pendingBonusCount > 0 && (
                <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
                  {pendingBonusCount} pending
                </span>
              )}
            </Link>
          </div>
          <p className="text-gray-600 mt-2 max-w-3xl">
            Preview or download commission lines by job. Each person&apos;s <strong>comp plan</strong> and{' '}
            <strong>override %</strong> come from their user assignment. Plan <strong>bonus tiers</strong> use the person&apos;s
            monthly sits or close rate. The org <strong>18% commission pool cap</strong> applies per job on top of the
            commissionable base below.
          </p>
          <div className="mt-4 max-w-3xl rounded-lg border border-brand-100 bg-brand-50/80 px-4 py-3 text-sm text-brand-900">
            <p className="font-semibold text-brand-900">Commissionable base</p>
            <p className="mt-1 text-brand-900/90">
              Shown in the table as <strong>Commissionable base</strong>: signed contract + signed change orders, <strong>minus sales tax only</strong> — the dealer fee is never deducted{' '}
              (same number used for the pool cap). If the export used an estimate, a note appears on that row.
            </p>
          </div>

          <div className="mt-6 flex flex-col sm:flex-row gap-4 sm:items-end">
            <div>
              <label className="block text-sm font-medium text-gray-700">From</label>
              <input
                type="date"
                className="mt-1 border rounded-lg px-3 py-2 text-gray-900"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700">To</label>
              <input
                type="date"
                className="mt-1 border rounded-lg px-3 py-2 text-gray-900"
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </div>
            <button
              type="button"
              onClick={load}
              disabled={loading}
              className="px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400 text-sm font-medium"
            >
              {loading ? 'Loading…' : 'Preview'}
            </button>
            <button
              type="button"
              onClick={downloadCsv}
              className="px-4 py-2 bg-gray-900 text-white rounded-lg hover:bg-gray-800 text-sm font-medium"
            >
              Download CSV
            </button>
          </div>

          {error && <p className="mt-4 text-sm text-red-600">{error}</p>}

          {skippedOpportunityIds.length > 0 && (
            <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <p className="font-semibold">
                {skippedOpportunityIds.length} sit{skippedOpportunityIds.length === 1 ? '' : 's'} skipped for
                missing inspection timestamp
              </p>
              <p className="mt-1 text-amber-800">
                These opportunities have a qualifying inspection outcome but no reliable date to pay it
                against, so they were excluded rather than dated from an unrelated edit. Not reflected in
                tier bonuses below — check each opportunity&apos;s inspection status history.
              </p>
            </div>
          )}

          {selfGenConflictJobIds.length > 0 && (
            <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <p className="font-semibold">
                {selfGenConflictJobIds.length} self-generated job
                {selfGenConflictJobIds.length === 1 ? '' : 's'} also credited to a setter
              </p>
              <p className="mt-1 text-amber-800">
                A deal cannot be both self-generated and setter-attributed. The self-generated
                commission line was NOT paid on {selfGenConflictJobIds.length === 1 ? 'this job' : 'these jobs'} —
                paying both would push the job past the commission pool cap and scale every other
                line on it down. Fix the opportunity&apos;s setter or its self-generated flag, then
                re-run this preview.
              </p>
            </div>
          )}

          {rowCount > 0 && (
            <p className="mt-4 text-sm text-gray-600">
              {rowCount} line{rowCount === 1 ? '' : 's'} loaded.
            </p>
          )}

          {rows.length > 0 && (
            <div className="mt-6 overflow-x-auto border rounded-lg">
              <table className="min-w-full text-sm">
                <thead className="bg-gray-50 text-left text-gray-700">
                  <tr>
                    <th className="px-3 py-2 font-medium min-w-[140px]">Job</th>
                    <th className="px-3 py-2 font-medium">Date</th>
                    <th className="px-3 py-2 font-medium">Person</th>
                    <th className="px-3 py-2 font-medium">Role</th>
                    <th className="px-3 py-2 font-medium">Plan</th>
                    <th className="px-3 py-2 font-medium text-right">Commissionable base</th>
                    <th className="px-3 py-2 font-medium text-right">Pool cap</th>
                    <th className="px-3 py-2 font-medium text-right">Eff. %</th>
                    <th className="px-3 py-2 font-medium text-right">Raw $</th>
                    <th className="px-3 py-2 font-medium text-right">Paid $</th>
                    <th className="px-3 py-2 font-medium">Cap</th>
                    <th className="px-3 py-2 font-medium min-w-[160px]">Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i} className="border-t border-gray-100">
                      <td className="px-3 py-2 text-gray-900 align-top">
                        <div className="font-mono text-sm font-medium text-gray-900 whitespace-nowrap">
                          {r.job_number}
                        </div>
                        <div
                          className="text-xs text-gray-700 mt-0.5 max-w-[220px] leading-snug"
                          title={r.customer_name || undefined}
                        >
                          {r.customer_name?.trim() ? r.customer_name : <span className="text-gray-600">—</span>}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-gray-700 whitespace-nowrap">{r.sale_date || '—'}</td>
                      <td className="px-3 py-2 text-gray-900">{r.user_name}</td>
                      <td className="px-3 py-2 text-gray-600">{formatParticipantRole(r.participant_role)}</td>
                      <td className="px-3 py-2 text-gray-700 max-w-[140px] truncate" title={r.comp_plan_name || ''}>
                        {r.comp_plan_name || '—'}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {r.commission_comp_base != null ? r.commission_comp_base.toFixed(2) : '—'}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {r.pool_cap != null ? r.pool_cap.toFixed(2) : '—'}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.effective_rate_pct.toFixed(2)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.raw_commission.toFixed(2)}</td>
                      <td className="px-3 py-2 text-right font-medium tabular-nums">{r.scaled_commission.toFixed(2)}</td>
                      <td className="px-3 py-2 text-gray-600">{r.pool_cap_enforced ? 'Yes' : ''}</td>
                      <td className="px-3 py-2 text-gray-600 text-xs max-w-[220px]" title={r.note || undefined}>
                        {r.note || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="mt-8 text-xs text-gray-700 space-y-1">
            <p>
              <strong>Who appears on a job:</strong> <strong>Sales rep</strong> from the job, plus{' '}
              <strong>Setter</strong> and <strong>Closer</strong> from the linked opportunity when set (each person once).
            </p>
            <p>
              <strong>Pool cap:</strong> if raw commissions exceed the cap, amounts are scaled down proportionally
              (same job).
            </p>
            <p>
              <strong>Hybrid plans:</strong> <strong>% of Sale</strong> and <strong>$ per Job</strong> components are
              auto-calculated per sale and count inside the pool cap. <strong>Hourly</strong> and{' '}
              <strong>per-unit</strong> components are paid at period level (hours entry / sit-and-sale units), so they
              show $0 here by design.
            </p>
            <p>
              <strong>Hourly / unit plans:</strong> not auto-calculated in export; row shows $0 with a note— enter
              manually or extend plans.
            </p>
          </div>

          {/* Pays the rep who ran the inspection: door-knocking companies, or any company with a rate already saved. */}
          <InspectionCommissionRateCard canvassing={features.canvassing} />
        </div>
      </div>
    </div>
  )
}
