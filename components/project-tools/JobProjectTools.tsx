'use client'

import { useState } from 'react'

import { useOrgFeatures } from '@/hooks/useOrgFeatures'
import BudgetCard from './BudgetCard'
import DailyLogCard from './DailyLogCard'
import ScheduleCard from './ScheduleCard'
import SelectionsCard from './SelectionsCard'
import VendorBillsCard from './VendorBillsCard'

/**
 * The project tools on a job page (feature `projectTools`). Two groups so each sits on the tab where it belongs:
 * `crews` = Schedule + Daily log; `money` = Budget vs actual + Bills (switch `tradeBills`) + Selections. Each card loads its own data and hides when the
 * caller may not see it (budget needs job financials).
 */
export default function JobProjectTools({ part, jobId, canEdit, isOwner, onLedgerMutated }: { part: 'crews' | 'money'; jobId: string; canEdit: boolean; isOwner: boolean; onLedgerMutated?: () => void }) {
  const features = useOrgFeatures()
  const [billsVersion, setBillsVersion] = useState(0)
  if (part === 'crews') {
    return (
      <div className="flex flex-col gap-4">
        <ScheduleCard jobId={jobId} />
        <DailyLogCard jobId={jobId} canEdit={canEdit} />
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-4">
      <BudgetCard jobId={jobId} onLedgerMutated={onLedgerMutated} canEditCodes={isOwner} refreshKey={billsVersion} />
      {features.tradeBills && features.jobCosts ? (
        <div id="job-bills" data-job-tab="money" className="scroll-mt-32 empty:hidden lg:scroll-mt-20">
          <VendorBillsCard jobId={jobId} onChanged={() => { setBillsVersion((v) => v + 1); onLedgerMutated?.() }} />
        </div>
      ) : null}
      <SelectionsCard jobId={jobId} />
    </div>
  )
}
