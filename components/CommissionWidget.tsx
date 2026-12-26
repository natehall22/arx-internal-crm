'use client'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import PayCalculator from '@/components/PayCalculator'
import { isSetterLikeRole } from '@/lib/dashboard-setter-role'
import { canUseManagerStatementView } from '@/lib/payroll-statement-roles'
import { formatVolumeBonusTierRange } from '@/lib/volume-bonus-display'
import {
  formatCompPlanUnitShortLabel,
  getCompPlanUnitHint,
} from '@/lib/comp-plan-unit-types'
import { parseDateValue, ymdOfLocalDate } from '@/lib/timezone'

interface Commission {
  id: string
  sale_amount: number
  commissionable_amount?: number | null
  commission_amount: number
  bonus_amount: number
  total_amount: number
  status: 'pending' | 'approved' | 'paid' | 'disputed'
  commission_period: string
  created_at: string
  projects?: { address_text: string }
  opportunities?: { address_text: string }
}

interface CommissionSummary {
  thisPeriod: number
  lastPeriod: number
  pending: number
  ytd: number
  thisWeek: number
}

interface CommissionSettings {
  commission_period: 'weekly' | 'bi-weekly' | 'monthly'
  week_start_day: number
  bi_weekly_start_date?: string
}

interface HybridComponent {
  type: 'hourly' | 'percentage' | 'flat_per_job' | 'per_unit'
  rate: number
  unit_type?: string
  description?: string
}

interface CompPlanDetails {
  id: string
  name: string
  plan_type: string
  base_percentage: number | null
  flat_rate: number | null
  flat_amount: number | null
  hourly_rate: number | null
  unit_rate: number | null
  unit_type: string | null
  hybrid_components: HybridComponent[] | null
  volume_bonuses: any[]
  team_overrides: any[]
  readme?: string
}

interface VolumeTier {
  min_volume: number
  max_volume: number | null
  bonus_type: 'percentage' | 'flat'
  bonus_value: number
  tier_metric?: 'closing_rate' | 'sits' | null
}

export default function CommissionWidget() {
  const [loading, setLoading] = useState(true)
  const [mounted, setMounted] = useState(false)
  const [commissions, setCommissions] = useState<Commission[]>([])
  const [summary, setSummary] = useState<CommissionSummary>({
    thisPeriod: 0,
    lastPeriod: 0,
    pending: 0,
    ytd: 0,
    thisWeek: 0,
  })
  const [hasCompPlan, setHasCompPlan] = useState(false)
  const [commissionSettings, setCommissionSettings] = useState<CommissionSettings>({
    commission_period: 'monthly',
    week_start_day: 0,
  })
  const [compPlanDetails, setCompPlanDetails] = useState<CompPlanDetails | null>(null)
  const [userRole, setUserRole] = useState<string>('')
  const [showCompPlanModal, setShowCompPlanModal] = useState(false)
  const [showCalculator, setShowCalculator] = useState(false)

  useEffect(() => {
    setMounted(true)
  }, [])

  useEffect(() => {
    if (mounted) {
      loadCommissions()
    }
  }, [mounted])

  // Helper function to get period boundaries
  const getPeriodBoundaries = (settings: CommissionSettings, periodOffset: number = 0) => {
    const now = new Date()
    let periodStart: Date
    let periodEnd: Date

    if (settings.commission_period === 'monthly') {
      periodStart = new Date(now.getFullYear(), now.getMonth() + periodOffset, 1)
      periodEnd = new Date(now.getFullYear(), now.getMonth() + periodOffset + 1, 0)
    } else if (settings.commission_period === 'weekly') {
      const dayOfWeek = now.getDay()
      const diff = dayOfWeek - settings.week_start_day
      const adjustedDiff = diff < 0 ? diff + 7 : diff
      periodStart = new Date(now)
      periodStart.setDate(now.getDate() - adjustedDiff + (periodOffset * 7))
      periodEnd = new Date(periodStart)
      periodEnd.setDate(periodStart.getDate() + 6)
    } else { // bi-weekly
      const refDate = settings.bi_weekly_start_date 
        ? parseDateValue(settings.bi_weekly_start_date) 
        : new Date(now.getFullYear(), 0, 1)
      const daysSinceRef = Math.floor((now.getTime() - refDate.getTime()) / (1000 * 60 * 60 * 24))
      const periodNumber = Math.floor(daysSinceRef / 14)
      periodStart = new Date(refDate)
      periodStart.setDate(refDate.getDate() + ((periodNumber + periodOffset) * 14))
      periodEnd = new Date(periodStart)
      periodEnd.setDate(periodStart.getDate() + 13)
    }

    return {
      start: ymdOfLocalDate(periodStart),
      end: ymdOfLocalDate(periodEnd),
    }
  }

  const [loadError, setLoadError] = useState(false)

  // Read on the server (GET /api/commissions/mine: own rows only; GET /api/user/comp-plan: own plan). The browser holds no
  // database session, so the old browser reads never answered and the card stayed a loading placeholder.
  const loadCommissions = async () => {
    setLoadError(false)
    const yearStartStr = ymdOfLocalDate(new Date(new Date().getFullYear(), 0, 1))
    let mine: { role?: string; settings?: Partial<CommissionSettings> | null; recent?: Commission[]; year?: Array<{ total_amount: number | null; commission_period: string; status: string }> }
    try {
      const [mineRes, planRes] = await Promise.all([
        fetch(`/api/commissions/mine?since=${yearStartStr}`, { cache: 'no-store' }),
        fetch('/api/user/comp-plan', { cache: 'no-store' }),
      ])
      if (!mineRes.ok) throw new Error(`HTTP ${mineRes.status}`)
      mine = await mineRes.json()
      const planBody = planRes.ok ? ((await planRes.json().catch(() => null)) as { hasCompPlan?: boolean; compPlan?: Record<string, any> | null } | null) : null
      const plan = planBody?.hasCompPlan ? planBody.compPlan : null
      if (plan) {
        setHasCompPlan(true)
        setCompPlanDetails({
          id: plan.id,
          name: plan.name,
          plan_type: plan.plan_type || 'percentage',
          base_percentage: plan.base_percentage,
          flat_rate: plan.flat_rate,
          flat_amount: plan.flat_amount,
          hourly_rate: plan.hourly_rate,
          unit_rate: plan.unit_rate,
          unit_type: plan.unit_type,
          hybrid_components: plan.hybrid_components || null,
          volume_bonuses: plan.volume_bonuses || [],
          team_overrides: plan.team_overrides || [],
          readme: plan.readme,
        })
      } else {
        setHasCompPlan(false)
        setCompPlanDetails(null)
      }
    } catch (err) {
      console.error('Commission card load failed:', err)
      setLoadError(true)
      setLoading(false)
      return
    }

    setUserRole(mine.role || '')
    const settings: CommissionSettings = { commission_period: 'monthly', week_start_day: 0, ...(mine.settings || {}) }
    setCommissionSettings(settings)

    const now = new Date()
    const thisPeriod = getPeriodBoundaries(settings, 0)
    const lastPeriod = getPeriodBoundaries(settings, -1)
    
    // Calculate this week's boundaries (always Sunday to Saturday)
    const dayOfWeek = now.getDay()
    const weekStart = new Date(now)
    weekStart.setDate(now.getDate() - dayOfWeek)
    weekStart.setHours(0, 0, 0, 0)
    const weekEnd = new Date(weekStart)
    weekEnd.setDate(weekStart.getDate() + 6)
    weekEnd.setHours(23, 59, 59, 999)

    setCommissions(mine.recent || [])
    const allCommissions = mine.year || null

    if (allCommissions) {
      const thisPeriodTotal = allCommissions
        .filter(c => c.commission_period >= thisPeriod.start && c.commission_period <= thisPeriod.end)
        .reduce((sum, c) => sum + (c.total_amount || 0), 0)

      const lastPeriodTotal = allCommissions
        .filter(c => c.commission_period >= lastPeriod.start && c.commission_period <= lastPeriod.end)
        .reduce((sum, c) => sum + (c.total_amount || 0), 0)

      const pending = allCommissions
        .filter(c => c.status === 'pending')
        .reduce((sum, c) => sum + (c.total_amount || 0), 0)

      const ytd = allCommissions
        .reduce((sum, c) => sum + (c.total_amount || 0), 0)

      // Calculate this week's total
      const weekStartStr = ymdOfLocalDate(weekStart)
      const weekEndStr = ymdOfLocalDate(weekEnd)
      const thisWeekTotal = allCommissions
        .filter(c => c.commission_period >= weekStartStr && c.commission_period <= weekEndStr)
        .reduce((sum, c) => sum + (c.total_amount || 0), 0)

      setSummary({ thisPeriod: thisPeriodTotal, lastPeriod: lastPeriodTotal, pending, ytd, thisWeek: thisWeekTotal })
    }

    setLoading(false)
  }

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'paid': return 'bg-green-100 text-green-700'
      case 'approved': return 'bg-blue-100 text-blue-700'
      case 'pending': return 'bg-amber-100 text-amber-700'
      case 'disputed': return 'bg-red-100 text-red-700'
      default: return 'bg-gray-100 text-gray-700'
    }
  }

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(amount)
  }

  if (loading || loadError) {
    return (
      <div className="bg-white rounded-xl shadow-sm p-6 border border-gray-100" role={loadError ? 'alert' : undefined}>
        {loadError ? (
          <>
            <h2 className="text-lg font-semibold text-gray-900">My Commissions</h2>
            <p className="mt-2 text-sm text-gray-900">Could not load your commissions.</p>
            <button type="button" onClick={() => { setLoading(true); void loadCommissions() }} className="mt-3 min-h-[44px] rounded-ui border border-gray-300 px-4 text-sm font-medium text-gray-900">
              Try again
            </button>
          </>
        ) : (
          <div className="animate-pulse">
            <div className="h-6 bg-gray-200 rounded w-1/3 mb-4"></div>
            <div className="h-20 bg-gray-100 rounded"></div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="bg-white rounded-xl shadow-sm p-6 border border-gray-100">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-gray-900">My Commissions</h2>
        <span className="text-2xl">💰</span>
      </div>

      {/* Weekly Pay Estimate - Prominent Display */}
      <div className="bg-brand-700 rounded-xl p-4 mb-4 text-white">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-brand-100 text-sm font-medium">This Week's Pay</p>
            <p className="text-3xl font-bold mt-1">{formatCurrency(summary.thisWeek)}</p>
          </div>
          <div className="w-12 h-12 bg-white/20 rounded-full flex items-center justify-center">
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
        </div>
        {!hasCompPlan && (
          <p className="text-brand-100 text-xs mt-2">No comp plan assigned - contact your manager</p>
        )}
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 gap-3 mb-6">
        <div className="bg-gradient-to-br from-green-50 to-emerald-50 rounded-lg p-3">
          <p className="text-xs text-green-600 font-medium">
            This {commissionSettings.commission_period === 'monthly' ? 'Month' : commissionSettings.commission_period === 'weekly' ? 'Week' : 'Period'}
          </p>
          <p className="text-xl font-bold text-green-700">{formatCurrency(summary.thisPeriod)}</p>
        </div>
        <div className="bg-gradient-to-br from-blue-50 to-brand-50 rounded-lg p-3">
          <p className="text-xs text-blue-600 font-medium">YTD Total</p>
          <p className="text-xl font-bold text-blue-700">{formatCurrency(summary.ytd)}</p>
        </div>
        <div className="bg-gradient-to-br from-amber-50 to-orange-50 rounded-lg p-3">
          <p className="text-xs text-amber-600 font-medium">Pending</p>
          <p className="text-xl font-bold text-amber-700">{formatCurrency(summary.pending)}</p>
        </div>
        <div className="bg-gradient-to-br from-gray-50 to-slate-50 rounded-lg p-3">
          <p className="text-xs text-gray-600 font-medium">
            Last {commissionSettings.commission_period === 'monthly' ? 'Month' : commissionSettings.commission_period === 'weekly' ? 'Week' : 'Period'}
          </p>
          <p className="text-xl font-bold text-gray-700">{formatCurrency(summary.lastPeriod)}</p>
        </div>
      </div>

      {/* Recent Commissions */}
      <div>
        <h3 className="text-sm font-medium text-gray-700 mb-3">Recent Commissions</h3>
        {commissions.length === 0 ? (
          <p className="text-sm text-gray-700 text-center py-4">No commissions yet</p>
        ) : (
          <div className="space-y-2">
            {commissions.map((commission) => (
              <div
                key={commission.id}
                className="flex items-center justify-between p-3 bg-gray-50 rounded-lg"
              >
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-gray-900 truncate">
                    {commission.projects?.address_text || commission.opportunities?.address_text || 'Sale'}
                  </p>
                  <p className="text-xs text-gray-700">
                    {new Date(commission.created_at).toLocaleDateString()}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span className={`px-2 py-0.5 text-xs rounded-full ${getStatusColor(commission.status)}`}>
                    {commission.status}
                  </span>
                  <span className="font-semibold text-green-600">
                    {formatCurrency(commission.total_amount)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Period-over-Period Change */}
      {summary.lastPeriod > 0 && (
        <div className="mt-4 pt-4 border-t">
          <div className="flex items-center gap-2">
            {summary.thisPeriod >= summary.lastPeriod ? (
              <>
                <span className="text-green-500">↑</span>
                <span className="text-sm text-gray-600">
                  {Math.round(((summary.thisPeriod - summary.lastPeriod) / summary.lastPeriod) * 100)}% vs last {commissionSettings.commission_period === 'monthly' ? 'month' : commissionSettings.commission_period === 'weekly' ? 'week' : 'period'}
                </span>
              </>
            ) : (
              <>
                <span className="text-red-500">↓</span>
                <span className="text-sm text-gray-600">
                  {Math.round(((summary.lastPeriod - summary.thisPeriod) / summary.lastPeriod) * 100)}% vs last {commissionSettings.commission_period === 'monthly' ? 'month' : commissionSettings.commission_period === 'weekly' ? 'week' : 'period'}
                </span>
              </>
            )}
          </div>
        </div>
      )}

      {/* Action Buttons */}
      <div className="mt-4 pt-4 border-t space-y-2">
        {/* My Comp Plan Button */}
        <button 
          onClick={() => setShowCompPlanModal(true)}
          className="flex items-center justify-center gap-2 w-full min-h-[44px] py-2 px-4 bg-purple-50 text-purple-600 rounded-lg hover:bg-purple-100 transition-colors text-sm font-medium"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
          </svg>
          My Comp Plan
        </button>
        
        <button 
          onClick={() => setShowCalculator(true)}
          className="flex items-center justify-center gap-2 w-full min-h-[44px] py-2 px-4 bg-green-50 text-green-800 rounded-lg hover:bg-green-100 transition-colors text-sm font-medium"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 7h6m0 10v-3m-3 3h.01M9 17h.01M9 14h.01M12 14h.01M15 11h.01M12 11h.01M9 11h.01M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
          </svg>
          What could I make?
        </button>

        <Link
          href="/commissions/statement"
          className="flex items-center justify-center gap-2 w-full min-h-[44px] py-2 px-4 bg-violet-50 text-violet-700 rounded-lg hover:bg-violet-100 transition-colors text-sm font-medium"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
          </svg>
          Pay statement
        </Link>

        {canUseManagerStatementView(userRole) && (
          <Link
            href="/commissions/team"
            className="flex items-center justify-center gap-2 w-full min-h-[44px] py-2 px-4 bg-slate-50 text-slate-700 rounded-lg hover:bg-slate-100 transition-colors text-sm font-medium"
          >
            Team pay statements
          </Link>
        )}

        {/* Advanced Estimator Link */}
        <Link 
          href="/commissions/estimator"
          className="flex items-center justify-center gap-2 w-full min-h-[44px] py-2 px-4 bg-brand-50 text-brand-700 rounded-lg hover:bg-brand-100 transition-colors text-sm font-medium"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
          </svg>
          Advanced Estimator
        </Link>
      </div>

      {/* Comp Plan Modal */}
      {showCompPlanModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl max-w-lg w-full max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b sticky top-0 bg-white rounded-t-2xl">
              <div className="flex items-center justify-between">
                <h2 className="text-xl font-bold text-gray-900">My Compensation Plan</h2>
                <button 
                  onClick={() => setShowCompPlanModal(false)}
                  className="p-2 hover:bg-gray-100 rounded-lg"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </div>
            
            <div className="p-6">
              {!hasCompPlan || !compPlanDetails ? (
                <div className="text-center py-8">
                  <div className="w-16 h-16 bg-amber-100 rounded-full flex items-center justify-center mx-auto mb-4">
                    <svg className="w-8 h-8 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                    </svg>
                  </div>
                  <h3 className="text-lg font-medium text-gray-900 mb-2">No Comp Plan Assigned</h3>
                  <p className="text-gray-700">Contact your manager to get a compensation plan assigned to your account.</p>
                </div>
              ) : (
                <div className="space-y-6">
                  {/* Plan Name & Type */}
                  <div className="bg-brand-700 rounded-xl p-4 text-white">
                    <p className="text-brand-100 text-sm">Your Plan</p>
                    <h3 className="text-2xl font-bold">{compPlanDetails.name}</h3>
                    <p className="text-brand-100 text-sm mt-1 capitalize">{compPlanDetails.plan_type.replace('_', ' ')} Plan</p>
                  </div>
                  
                  {/* Base Rate - varies by plan type */}
                  <div className="bg-gray-50 rounded-xl p-4">
                    <h4 className="font-semibold text-gray-900 mb-2">
                      {compPlanDetails.plan_type === 'hourly' ? 'Hourly Rate' : 
                       compPlanDetails.plan_type === 'unit_based' ? 'Per Unit Rate' :
                       compPlanDetails.plan_type === 'hybrid' ? 'Compensation Components' :
                       'Base Commission Rate'}
                    </h4>
                    {compPlanDetails.plan_type === 'hourly' ? (
                      <p className="text-2xl font-bold text-green-600">${compPlanDetails.hourly_rate?.toLocaleString() || 0}/hour</p>
                    ) : compPlanDetails.plan_type === 'flat_rate' ? (
                      <p className="text-2xl font-bold text-green-600">${(compPlanDetails.flat_rate || compPlanDetails.flat_amount)?.toLocaleString() || 0} per job</p>
                    ) : compPlanDetails.plan_type === 'unit_based' ? (
                      <div>
                        <p className="text-2xl font-bold text-green-600">
                          ${compPlanDetails.unit_rate?.toLocaleString() || 0} per {compPlanDetails.unit_type || 'unit'}
                        </p>
                        {getCompPlanUnitHint(compPlanDetails.unit_type) && (
                          <p className="text-sm text-gray-700 mt-1">
                            {getCompPlanUnitHint(compPlanDetails.unit_type)}
                          </p>
                        )}
                      </div>
                    ) : compPlanDetails.plan_type === 'hybrid' && compPlanDetails.hybrid_components ? (
                      <div className="space-y-2">
                        {compPlanDetails.hybrid_components.map((comp, idx) => (
                          <div key={idx} className="flex items-center justify-between p-2 bg-white rounded-lg border">
                            <span className="text-gray-700 capitalize">
                              {comp.type === 'hourly' ? 'Hourly Rate' :
                               comp.type === 'percentage' ? 'Commission' :
                               comp.type === 'flat_per_job' ? 'Per Job' :
                               `Per ${formatCompPlanUnitShortLabel(comp.unit_type)}`}
                              {comp.description && <span className="text-gray-700 text-sm ml-1">({comp.description})</span>}
                            </span>
                            <span className="font-semibold text-green-600">
                              {comp.type === 'hourly' ? `$${comp.rate}/hr` :
                               comp.type === 'percentage' ? `${comp.rate}%` :
                               comp.type === 'flat_per_job' ? `$${comp.rate}/job` :
                               `$${comp.rate}/${comp.unit_type || 'unit'}`}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-2xl font-bold text-green-600">{compPlanDetails.base_percentage || 0}% of sale</p>
                    )}
                  </div>
                  
                  {/* Hourly Plan Notice */}
                  {compPlanDetails.plan_type === 'hourly' && (
                    <div className="bg-blue-50 rounded-xl p-4 border border-blue-100">
                      <h4 className="font-semibold text-blue-900 mb-2">Hourly Compensation</h4>
                      <p className="text-sm text-blue-800">
                        Your compensation is based on hours worked. Track your hours through the time tracking system. 
                        Commission calculators don't apply to hourly plans.
                      </p>
                    </div>
                  )}
                  
                  {/* Hybrid Plan Notice */}
                  {compPlanDetails.plan_type === 'hybrid' && (
                    <div className="bg-purple-50 rounded-xl p-4 border border-purple-100">
                      <h4 className="font-semibold text-purple-900 mb-2">Hybrid Compensation</h4>
                      <p className="text-sm text-purple-800">
                        Your pay combines multiple components. Each component is calculated separately and added together for your total compensation.
                      </p>
                    </div>
                  )}
                  
                  {/* Unit-Based Plan Notice */}
                  {compPlanDetails.plan_type === 'unit_based' && (
                    <div className="bg-teal-50 rounded-xl p-4 border border-teal-100">
                      <h4 className="font-semibold text-teal-900 mb-2">Per-Unit Compensation</h4>
                      <p className="text-sm text-teal-800">
                        Your pay is based on the quantity of work completed. Track your units through job completion records.
                      </p>
                    </div>
                  )}
                  
                  {/* Bonus tiers (sits / close rate) */}
                  {compPlanDetails.volume_bonuses && compPlanDetails.volume_bonuses.length > 0 && (
                    <div className="bg-gray-50 rounded-xl p-4">
                      <h4 className="font-semibold text-gray-900 mb-3">Bonus Tiers</h4>
                      <p className="text-sm text-gray-600 mb-3">Hit these thresholds to earn bonus commissions:</p>
                      <div className="space-y-2">
                        {compPlanDetails.volume_bonuses.map((tier: VolumeTier, idx: number) => {
                          const nextTier = compPlanDetails.volume_bonuses[idx + 1]
                          return (
                          <div key={idx} className="flex items-center justify-between p-3 bg-white rounded-lg border">
                            <span className="text-gray-700">
                              {formatVolumeBonusTierRange(tier, {
                                nextMinVolume: nextTier?.min_volume ?? null,
                              })}
                            </span>
                            <span className="font-semibold text-green-600">
                              {tier.bonus_type === 'percentage' ? `+${tier.bonus_value}%` : `+$${tier.bonus_value}`}
                            </span>
                          </div>
                          )
                        })}
                      </div>
                    </div>
                  )}
                  
                  {/* Team Overrides (for managers) */}
                  {compPlanDetails.team_overrides && compPlanDetails.team_overrides.length > 0 && (
                    <div className="bg-gray-50 rounded-xl p-4">
                      <h4 className="font-semibold text-gray-900 mb-3">Team Override Bonuses</h4>
                      <p className="text-sm text-gray-600 mb-3">Earn overrides on your team's sales:</p>
                      <div className="space-y-2">
                        {compPlanDetails.team_overrides.map((tier: any, idx: number) => (
                          <div key={idx} className="flex items-center justify-between p-3 bg-white rounded-lg border">
                            <span className="text-gray-700">
                              Team Volume: ${tier.min_team_volume?.toLocaleString() || 0}+
                            </span>
                            <span className="font-semibold text-blue-600">
                              {tier.override_type === 'percentage' ? `${tier.override_value}%` : `$${tier.override_value}`}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  
                  {/* Custom Readme */}
                  {compPlanDetails.readme && (
                    <div className="bg-blue-50 rounded-xl p-4 border border-blue-100">
                      <h4 className="font-semibold text-blue-900 mb-2">Additional Details</h4>
                      <div className="text-sm text-blue-800 whitespace-pre-wrap">{compPlanDetails.readme}</div>
                    </div>
                  )}
                  
                  {/* Role-Specific Tips */}
                  <div className="bg-amber-50 rounded-xl p-4 border border-amber-100">
                    <h4 className="font-semibold text-amber-900 mb-2">
                      {compPlanDetails.plan_type === 'hourly' ? 'Hourly Employee Tips' :
                       compPlanDetails.plan_type === 'unit_based' ? 'Per-Unit Pay Tips' :
                       compPlanDetails.plan_type === 'hybrid' ? 'Hybrid Plan Tips' :
                       isSetterLikeRole(userRole) ? 'Setter Tips' : 
                       userRole === 'manager' || userRole === 'sales_manager' ? 'Manager Tips' : 'Closer Tips'}
                    </h4>
                    <ul className="text-sm text-amber-800 space-y-1 list-disc list-inside">
                      {compPlanDetails.plan_type === 'hourly' ? (
                        <>
                          <li>Log your hours accurately and on time</li>
                          <li>Overtime may be available - check with your manager</li>
                          <li>Your pay is based on hours worked, not sales volume</li>
                        </>
                      ) : compPlanDetails.plan_type === 'unit_based' ? (
                        <>
                          <li>Track your completed units accurately for each job</li>
                          <li>More units completed = higher earnings</li>
                          <li>Quality work ensures units are counted correctly</li>
                        </>
                      ) : compPlanDetails.plan_type === 'hybrid' ? (
                        <>
                          <li>Your pay combines multiple compensation types</li>
                          <li>Track both hours and production for accurate pay</li>
                          <li>Each component is calculated and paid separately</li>
                        </>
                      ) : isSetterLikeRole(userRole) ? (
                        <>
                          <li>Your commission is based on jobs that close from your sets</li>
                          <li>Quality sets lead to higher close rates</li>
                        </>
                      ) : (userRole === 'manager' || userRole === 'sales_manager') ? (
                        <>
                          <li>Earn on your personal sales plus team overrides</li>
                          <li>Team volume bonuses stack with personal bonuses</li>
                          <li>Help your team hit their goals to maximize earnings</li>
                        </>
                      ) : (
                        <>
                          <li>Your commission is based on total sale amount</li>
                          <li>Focus on quality to maximize close rate</li>
                        </>
                      )}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <PayCalculator open={showCalculator} onClose={() => setShowCalculator(false)} />
    </div>
  )
}
