'use client'

/** Staff screens that had no phone check, with long data (e2e/phone-fixtures.ts). The harness page's default case draws these. */
import { Suspense, type ComponentProps, type ReactNode } from 'react'

import GoalsClient from '@/app/admin/goals/GoalsClient'
import CampaignsPage from '@/app/admin/campaigns/page'
import PresetsPage from '@/app/admin/presets/page'
import PricingPage from '@/app/admin/pricing/page'
import SchedulingPage from '@/app/admin/scheduling/page'
import CrewsPage from '@/app/admin/crews/page'
import FinancingProgramsPage from '@/app/admin/financing-programs/page'
import MoneyAccessClient from '@/app/admin/money-access/MoneyAccessClient'
import PayrollHoursPage from '@/app/admin/payroll/[periodId]/hours/page'
import PayrollPeriodsPage from '@/app/admin/payroll/periods/page'
import PayrollStatementsPage from '@/app/admin/payroll/statements/page'
import RegionsPage from '@/app/admin/regions/page'
import RolesPage from '@/app/admin/roles/page'
import SisuHubNav from '@/app/admin/sisu/SisuHubNav'
import AccountabilityClient from '@/app/admin/sisu/accountability/AccountabilityClient'
import SubContractorsPage from '@/app/admin/subs/page'
import TeamsPage from '@/app/admin/teams/page'
import CommissionsTeamPage from '@/app/commissions/team/page'
import NotificationsPage from '@/app/notifications/page'
import SettingsPage from '@/app/settings/page'
import SubJobDetailClient from '@/app/subs/jobs/[id]/SubJobDetailClient'
import SubJobsClient from '@/app/subs/jobs/SubJobsClient'
import SubWorkOrdersClient from '@/app/subs/work-orders/SubWorkOrdersClient'
import WorkOrderDetailClient from '@/app/work-orders/[id]/WorkOrderDetailClient'
import NewWorkOrderClient from '@/app/work-orders/new/NewWorkOrderClient'
import SupplierBills from '@/components/bills/SupplierBills'
import BuildersView from '@/components/builders/BuildersView'
import { EquipmentScreen, type EquipmentData } from '@/components/equipment/EquipmentScreen'
import FinalPhotosCard from '@/components/ops/FinalPhotosCard'
import { InventoryScreen } from '@/components/equipment/InventoryScreen'
import Nav from '@/components/Nav'
import ProjectDetailView from '@/components/projects/ProjectDetailView'
import PricebookView from '@/components/pricebook/PricebookView'
import { PageShell } from '@/components/ui/page-shell'
import { SubPortalLanguageProvider } from '@/lib/i18n/SubPortalLanguageContext'
import { billsPage } from '@/e2e/supplier-bills-fixtures'
import { PHONE_BUILDERS, PHONE_FLEET, PHONE_INVENTORY, PHONE_NEW_WORK_ORDER, PHONE_PRICEBOOK, PHONE_PROJECT, PHONE_SUB_COMPANY, PHONE_SUB_JOB, PHONE_SUB_JOBS, PHONE_SUB_WORK_ORDERS, PHONE_WORK_ORDER } from '@/e2e/phone-fixtures'

const sub = (node: ReactNode) => <SubPortalLanguageProvider>{node}</SubPortalLanguageProvider>
const pricebook = (canAdd: boolean) => (
  <div className="min-h-screen bg-gray-50">
    <Nav />
    <PricebookView rows={PHONE_PRICEBOOK} lists={[{ id: 'a', label: 'Company standard' }, { id: 'b', label: 'Hollis Property Management & Restoration' }]} selectedList="a" canAdd={canAdd} canEditPhotos={canAdd} showTaxable />
  </div>
)

export function phoneScreen(screen: string): ReactNode {
  switch (screen) {
    case 'phone-photo-grid': // e2e/photo-previews.spec.ts mocks its photo list and pictures
      return <PageShell width="detail"><FinalPhotosCard jobId="job-grid" trades={[]} roofing roofWork /></PageShell>
    case 'supplier-bills': // e2e/supplier-bills.spec.ts mocks what it reads and saves
    case 'supplier-bills-empty':
    case 'supplier-bills-many':
    case 'supplier-bills-look':
    case 'supplier-bills-pending':
      return <PageShell width="detail"><SupplierBills initial={billsPage(screen.split('-')[2])} startBill={null} startAdd={null} /></PageShell>
    case 'phone-inventory':
      return <PageShell width="detail"><InventoryScreen initial={PHONE_INVENTORY} /></PageShell>
    case 'phone-fleet':
      return <PageShell width="list"><EquipmentScreen initial={PHONE_FLEET as unknown as EquipmentData} /></PageShell>
    case 'phone-builders':
      return <PageShell width="list"><BuildersView list={PHONE_BUILDERS} /></PageShell>
    case 'phone-pricebook':
      return pricebook(true)
    case 'phone-pricebook-rep':
      return pricebook(false)
    case 'phone-project':
      return <ProjectDetailView {...PHONE_PROJECT} updateAddress={async () => {}} />
    case 'phone-goals':
      return (
        <div className="min-h-screen bg-gray-50">
          <Nav />
          <div className="mx-auto max-w-7xl px-4 py-8 max-sm:py-3 sm:px-6 lg:px-8"><h1 className="look-h1 mb-3 text-ui-title text-ink">Goals &amp; Forecast</h1><GoalsClient /></div>
        </div>
      )
    case 'phone-payroll-statements':
      return <PayrollStatementsPage />
    case 'phone-payroll-hours':
      return <PayrollHoursPage />
    case 'phone-campaigns':
      return <CampaignsPage />
    case 'phone-presets':
      return <PresetsPage />
    case 'phone-pricing':
      return <PricingPage />
    case 'phone-scheduling':
      return <Suspense><SchedulingPage /></Suspense>
    case 'phone-notifications':
      return <NotificationsPage />
    case 'phone-sub-jobs':
      return sub(<SubJobsClient jobs={PHONE_SUB_JOBS} companyName={PHONE_SUB_COMPANY} />)
    case 'phone-sub-job':
      return sub(<SubJobDetailClient job={PHONE_SUB_JOB as unknown as ComponentProps<typeof SubJobDetailClient>['job']} companyName={PHONE_SUB_COMPANY} />)
    case 'phone-sub-work-orders':
      return sub(<SubWorkOrdersClient workOrders={PHONE_SUB_WORK_ORDERS} companyName={PHONE_SUB_COMPANY} />)
    case 'phone-work-order':
      return <WorkOrderDetailClient initialWorkOrder={PHONE_WORK_ORDER} initialComments={[]} initialStatusHistory={[]} userRole="owner" />
    case 'phone-work-order-new':
      return <NewWorkOrderClient {...PHONE_NEW_WORK_ORDER} />
    case 'phone-settings':
      return <SettingsPage />
    case 'phone-payroll-periods':
      return <PayrollPeriodsPage />
    case 'phone-commissions-team':
      return <CommissionsTeamPage />
    case 'phone-financing':
      return <FinancingProgramsPage />
    case 'phone-admin-subs':
      return <SubContractorsPage />
    case 'phone-admin-crews':
      return <CrewsPage />
    case 'phone-admin-teams':
      return <TeamsPage />
    case 'phone-admin-regions':
      return <RegionsPage />
    case 'phone-admin-roles':
      return <RolesPage />
    case 'phone-money-access':
      return <div className="mx-auto max-w-3xl p-4"><MoneyAccessClient /></div>
    case 'phone-accountability':
      return (
        <div className="min-h-screen bg-surface-subtle text-ink">
          <Nav />
          <div className="mx-auto max-w-7xl px-4 py-3"><Suspense><SisuHubNav /></Suspense><div className="mt-3"><AccountabilityClient /></div></div>
        </div>
      )
    default:
      return null
  }
}
