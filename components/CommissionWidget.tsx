'use client'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { Calculator, ChevronRight, FileText, Receipt, Users } from 'lucide-react'
import PayCalculator from '@/components/PayCalculator'
import { MyPayNow } from '@/components/payroll/MyPayNow'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { useMyPay } from '@/hooks/useMyPay'
import { cn } from '@/lib/cn'
import { formatDateWeekday, formatMoney } from '@/lib/format'
import { isSetterLikeRole } from '@/lib/dashboard-setter-role'
import { canUseManagerStatementView } from '@/lib/payroll-statement-roles'
import { formatVolumeBonusTierRange } from '@/lib/volume-bonus-display'
import {
  formatCompPlanUnitShortLabel,
  getCompPlanUnitHint,
} from '@/lib/comp-plan-unit-types'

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

const ROW = 'flex min-h-tap w-full items-center gap-3 px-4 py-2.5 text-left text-ui-base font-medium text-ink hover:bg-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:px-5'
const Chevron = () => <ChevronRight aria-hidden="true" className="ml-auto h-5 w-5 shrink-0" strokeWidth={1.75} />
const icon = { 'aria-hidden': true, className: 'h-5 w-5 shrink-0', strokeWidth: 1.75 } as const

/**
 * "My pay" on the dashboard: the next check, what is still coming, the last check, and the ways in. The numbers are the pay
 * statement's own (lib/my-pay-summary.ts); this card adds nothing up.
 */
export default function CommissionWidget() {
  const { pay, failed, retry } = useMyPay()
  const [compPlanDetails, setCompPlanDetails] = useState<CompPlanDetails | null>(null)
  const [planFailed, setPlanFailed] = useState(false)
  const [planAttempt, setPlanAttempt] = useState(0)
  const [userRole, setUserRole] = useState('')
  const [showCompPlanModal, setShowCompPlanModal] = useState(false)
  const [showCalculator, setShowCalculator] = useState(false)
  const hasCompPlan = compPlanDetails !== null

  useEffect(() => {
    let live = true
    setPlanFailed(false)
    fetch('/api/user/comp-plan', { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const body = (await res.json()) as { role?: string | null; hasCompPlan?: boolean; compPlan?: CompPlanDetails | null }
        if (!live) return
        if (body.role) setUserRole(body.role)
        setCompPlanDetails(body.hasCompPlan && body.compPlan ? body.compPlan : null)
      })
      .catch(() => live && setPlanFailed(true))
    return () => {
      live = false
    }
  }, [planAttempt])

  return (
    <Card data-testid="my-pay-card">
      <CardHeader>
        <CardTitle>My pay</CardTitle>
      </CardHeader>
      <CardContent>
        <MyPayNow pay={pay} failed={failed} retry={retry} />
      </CardContent>

      <div className="divide-y divide-surface-line border-t border-surface-line">
        {pay?.coming ? (
          <div className="flex items-start justify-between gap-3 px-4 py-2.5 text-ink sm:px-5">
            <div className="min-w-0">
              <p className="text-ui-base font-medium">Still to come</p>
              <p className="text-ui-sm">{pay.coming.jobs} {pay.coming.jobs === 1 ? 'job' : 'jobs'} not finished or not paid for yet</p>
            </div>
            <p className="shrink-0 text-ui-base font-semibold tabular-nums">about {formatMoney(pay.coming.amount)}</p>
          </div>
        ) : null}
        {pay?.last ? (
          <Link href={`/commissions/statement/${pay.last.periodId}`} className={ROW}>
            <span className="min-w-0">
              <span className="block">Last check</span>
              <span className="block text-ui-sm font-normal">{formatDateWeekday(pay.last.payDate)}</span>
            </span>
            <span className="ml-auto shrink-0 font-semibold tabular-nums">{formatMoney(pay.last.amount)}</span>
            <ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0" strokeWidth={1.75} />
          </Link>
        ) : null}
        <button type="button" onClick={() => setShowCalculator(true)} className={ROW}>
          <Calculator {...icon} /> What could I make? <Chevron />
        </button>
        <button type="button" onClick={() => setShowCompPlanModal(true)} className={ROW}>
          <FileText {...icon} /> My Comp Plan <Chevron />
        </button>
        <Link href="/commissions/statement" className={ROW}>
          <Receipt {...icon} /> Pay statements <Chevron />
        </Link>
        {canUseManagerStatementView(userRole) ? (
          <Link href="/commissions/team" className={cn(ROW, 'last:rounded-b-card')}>
            <Users {...icon} /> Team pay statements <Chevron />
          </Link>
        ) : null}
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
              {planFailed ? (
                <div role="alert" className="py-8 text-center text-ink">
                  <p className="text-ui-base">Could not load your comp plan.</p>
                  <Button variant="secondary" className="mt-3" onClick={() => setPlanAttempt((n) => n + 1)}>Try again</Button>
                </div>
              ) : !hasCompPlan || !compPlanDetails ? (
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
    </Card>
  )
}
