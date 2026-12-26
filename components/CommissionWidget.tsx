'use client'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { Calculator, ChevronRight, FileText, Receipt, Users } from 'lucide-react'

import PayCalculator from '@/components/PayCalculator'
import { MyCompPlanDialog, type MyCompPlan } from '@/components/payroll/MyCompPlanDialog'
import { MyPayNow } from '@/components/payroll/MyPayNow'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { useMyPay } from '@/hooks/useMyPay'
import { cn } from '@/lib/cn'
import { COMMISSION_ROLES } from '@/lib/comp-plan-defaults'
import { formatDateWeekday, formatMoney } from '@/lib/format'
import { canUseManagerStatementView } from '@/lib/payroll-statement-roles'

const ROW = 'flex min-h-tap w-full items-center gap-3 px-4 py-2.5 text-left text-ui-base font-medium text-ink hover:bg-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:px-5'
const Chevron = () => <ChevronRight aria-hidden="true" className="ml-auto h-5 w-5 shrink-0" strokeWidth={1.75} />
const icon = { 'aria-hidden': true, className: 'h-5 w-5 shrink-0', strokeWidth: 1.75 } as const

/**
 * "My pay" on the dashboard: the next check, what is still coming, the last check, and the ways in. The numbers are the pay
 * statement's own (lib/my-pay-summary.ts); this card adds nothing up.
 */
export default function CommissionWidget({ role, wide = false }: { role?: string | null; /** Drawn across the page: from 1024px the check sits beside the rows. */ wide?: boolean }) {
  const { pay, failed, retry } = useMyPay()
  const [compPlanDetails, setCompPlanDetails] = useState<MyCompPlan | null>(null)
  const [planState, setPlanState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [planAttempt, setPlanAttempt] = useState(0)
  const [showCompPlanModal, setShowCompPlanModal] = useState(false)
  const [showCalculator, setShowCalculator] = useState(false)
  const userRole = role ?? ''
  const hasCompPlan = compPlanDetails !== null

  useEffect(() => {
    let live = true
    setPlanState('loading')
    fetch('/api/user/comp-plan', { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const body = (await res.json()) as { hasCompPlan?: boolean; compPlan?: MyCompPlan | null; assignment?: { override_percentage?: number | null } }
        if (!live) return
        setCompPlanDetails(body.hasCompPlan && body.compPlan ? { ...body.compPlan, override_percentage: body.assignment?.override_percentage ?? null } : null)
        setPlanState('ready')
      })
      .catch(() => live && setPlanState('failed'))
    return () => {
      live = false
    }
  }, [planAttempt])

  // Someone whose role does not earn commission (an owner, the office) is never told to ask for a plan. With no plan and no pay of any
  // kind there is nothing to show them; until that is known the card stays out of the way instead of flashing.
  const earns = COMMISSION_ROLES.has(userRole)
  const showPlan = earns || hasCompPlan
  if (!showPlan && !pay?.current?.amount && !pay?.coming && !pay?.last) return null

  return (
    <Card data-testid="my-pay-card" className={wide ? 'lg:grid lg:grid-cols-2' : undefined}>
      <div>
        <CardHeader>
          <CardTitle>My pay</CardTitle>
        </CardHeader>
        <CardContent>
          <MyPayNow pay={pay} failed={failed} retry={retry} />
        </CardContent>
        {pay?.coming || pay?.last ? (
          <div className="divide-y divide-surface-line border-t border-surface-line">
            {pay?.coming ? (
              <div className="flex items-start justify-between gap-3 px-4 py-2.5 text-ink sm:px-5">
                <div className="min-w-0">
                  <p className="text-ui-base font-medium">Still to come</p>
                  <p className="text-ui-sm">{pay.coming.jobs} more sold {pay.coming.jobs === 1 ? 'job' : 'jobs'}</p>
                </div>
                <p className="shrink-0 text-ui-base font-semibold tabular-nums">about {formatMoney(pay.coming.amount, { whole: true })}</p>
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
          </div>
        ) : null}
      </div>

      <div className={cn('divide-y divide-surface-line border-t border-surface-line', wide && 'lg:grid lg:auto-rows-fr lg:border-l lg:border-t-0')}>
        {showPlan ? (
          <>
            <button type="button" onClick={() => setShowCalculator(true)} className={ROW}>
              <Calculator {...icon} /> What could I make? <Chevron />
            </button>
            <button type="button" onClick={() => setShowCompPlanModal(true)} className={ROW}>
              <FileText {...icon} /> My Comp Plan <Chevron />
            </button>
          </>
        ) : null}
        <Link href="/commissions/statement" className={ROW}>
          <Receipt {...icon} /> Pay statements <Chevron />
        </Link>
        {canUseManagerStatementView(userRole) ? (
          <Link href="/commissions/team" className={cn(ROW, 'last:rounded-b-card')}>
            <Users {...icon} /> Team pay statements <Chevron />
          </Link>
        ) : null}
      </div>

      <MyCompPlanDialog open={showCompPlanModal} onClose={() => setShowCompPlanModal(false)} plan={compPlanDetails} failed={planState === 'failed'} loading={planState === 'loading'} retry={() => setPlanAttempt((n) => n + 1)} />
      <PayCalculator open={showCalculator} onClose={() => setShowCalculator(false)} />
    </Card>
  )
}
