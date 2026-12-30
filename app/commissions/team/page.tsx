import { requireAuth } from '@/lib/auth'
import { isPayrollAdminRole } from '@/lib/payroll-admin-access'

import TeamPayClient from './TeamPayClient'

export const dynamic = 'force-dynamic'

/** Team pay statements. Managers open it for their own direct reports; the team-members route decides who. */
export default async function CommissionsTeamPage() {
  const { profile } = await requireAuth()
  return <TeamPayClient fromPayroll={isPayrollAdminRole(profile.role)} />
}
