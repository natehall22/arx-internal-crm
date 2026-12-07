import { redirect } from 'next/navigation'

import { requireAuth } from '@/lib/auth'
import { payrollAdminAllowed } from '@/lib/payroll-admin-api'
import CompPlansClient from './CompPlansClient'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

export default async function CompPlansPage() {
  const { profile } = await requireAuth()
  // Pay plans are payroll data: the same gate as every comp-plan API (PAYROLL_ADMIN_ROLES + the money switch).
  if (!(await payrollAdminAllowed(profile))) redirect('/dashboard')
  return <CompPlansClient />
}
