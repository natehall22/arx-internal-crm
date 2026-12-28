import type { ReactNode } from 'react'
import { redirect } from 'next/navigation'
import { requireAuth } from '@/lib/auth'
import { isPayrollAdminRole } from '@/lib/payroll-admin-access'
import { financialsSwitchedOff } from '@/lib/financials-access'
import { requireOrgFeaturePage } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'

// Session, active-account check and the company fence all come from requireAuth (never raw auth.getUser).
export default async function PayrollLayout({ children }: { children: ReactNode }) {
  const { profile } = await requireAuth()
  if (!profile.role || !isPayrollAdminRole(profile.role)) {
    redirect('/dashboard')
  }
  // An owner's money OFF switch hides everyone's pay too.
  if (await financialsSwitchedOff(createServiceClient(), profile)) redirect('/dashboard')
  await requireOrgFeaturePage(profile.org_id, 'payroll')

  return <>{children}</>
}
