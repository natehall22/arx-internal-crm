'use client'

import type { OrgFeatures } from '@/lib/org-features'
import BudgetCard from './BudgetCard'
import DailyLogCard from './DailyLogCard'
import ScheduleCard from './ScheduleCard'
import SelectionsCard from './SelectionsCard'
import VendorBillsCard from './VendorBillsCard'

/**
 * The project tools on a job page (feature `projectTools`), and Bills (feature `tradeBills`, which does not need them). Two groups so each sits on the tab where it belongs:
 * `crews` = Schedule + Daily log; `money` = Budget vs actual + Bills (switch `tradeBills`) + Selections. Each card loads its own data and hides when the
 * caller may not see it (budget needs job financials). `features` is what the server resolved for the page: a switch read in the browser
 * starts at its default (off for these), so the cards would pop in late, or never when that read fails.
 */
export default function JobProjectTools({ part, features, jobId, canEdit, isOwner, ledgerVersion, onLedgerMutated }: { part: 'crews' | 'money'; features: Pick<OrgFeatures, 'projectTools' | 'tradeBills'>; jobId: string; canEdit: boolean; isOwner: boolean; /** Changes when a cost or a bill changed anywhere on the page. */ ledgerVersion?: number; onLedgerMutated?: () => void }) {
  const billsOn = features.tradeBills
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
      {features.projectTools ? <BudgetCard jobId={jobId} onLedgerMutated={onLedgerMutated} canEditCodes={isOwner} refreshKey={billsOn ? ledgerVersion : undefined} /> : null}
      {billsOn ? (
        <div id="job-bills" data-job-tab="money" className="scroll-mt-32 empty:hidden lg:scroll-mt-20">
          <VendorBillsCard jobId={jobId} refreshKey={ledgerVersion} onChanged={onLedgerMutated} />
        </div>
      ) : null}
      {features.projectTools ? <SelectionsCard jobId={jobId} /> : null}
    </div>
  )
}
