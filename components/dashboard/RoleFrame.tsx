'use client'

import CommissionWidget from '@/components/CommissionWidget'
import UnpaidReferralsAlert from '@/components/UnpaidReferralsAlert'
import MyPartnersCard from '@/components/referral-partners/MyPartnersCard'
import { useInspectionPrompts } from '@/components/dashboard/InspectionPrompts'
import { isDashboardPersonalKpiOrgWide } from '@/lib/dashboard-personal-kpi-scope'
import { pageHidden, type ClientOrgProfile } from '@/lib/org-profile'

/** Who gets the commission widget on the dashboard (the classic dashboard's own list, unchanged). */
const COMMISSION_WIDGET_ROLES = ['sales_rep', 'canvasser', 'rep', 'admin', 'manager', 'setter', 'setter_manager', 'regional_setter_manager', 'operations', 'sales_manager', 'regional_manager']
export const showsCommissionWidget = (role: string | null | undefined): boolean => COMMISSION_WIDGET_ROLES.includes(role || '')

export type RoleFrameData = { pendingPrompts: any[]; badgeCount: number; role: string; incentives: boolean }

/**
 * Everything the classic dashboard draws OUTSIDE its optional sections, drawn for EVERY role-dashboard viewer under the same
 * rules: the inspection-outcome pop-up and "Status Updates Needed" (owners and ops record outcomes too), Unpaid referrals and
 * My Partners (unless the company hides Referral Partners), the commission widget (its role list) and the badges link (Sisu on).
 * The same components; prompts and the badge count come from the server, the rest load their own data.
 */
export function RoleFrameTop({ frame, orgProfile }: { frame: RoleFrameData; orgProfile: ClientOrgProfile }) {
  const prompts = useInspectionPrompts(frame.pendingPrompts)
  const partners = !pageHidden(orgProfile, '/referral-partners')
  return (
    <>
      {prompts.modal}
      {partners ? <UnpaidReferralsAlert /> : null}
      {partners ? <MyPartnersCard /> : null}
      {prompts.reminder ? <div className="mb-4" data-frame="prompts">{prompts.reminder}</div> : null}
      {frame.incentives && frame.badgeCount > 0 && !isDashboardPersonalKpiOrgWide(frame.role) ? (
        <a href="/sisu" className="mb-4 inline-flex min-h-[44px] items-center gap-1.5 text-sm font-medium text-brand-800" data-frame="badges">
          <span aria-hidden="true">🏅</span>
          <span>{frame.badgeCount} {frame.badgeCount === 1 ? 'badge' : 'badges'} earned</span>
          <span aria-hidden="true">→</span>
        </a>
      ) : null}
    </>
  )
}

/** The commission widget, for the roles that had it on the classic dashboard (drawn under the cards). */
export function RoleFrameBottom({ frame }: { frame: RoleFrameData }) {
  return showsCommissionWidget(frame.role) ? <div className="mt-4" data-frame="commission"><CommissionWidget /></div> : null
}
