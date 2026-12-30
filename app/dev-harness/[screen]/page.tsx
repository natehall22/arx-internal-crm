'use client'

/**
 * Mobile-pass harness: renders client screens with no login so Playwright (e2e/mobile.spec.ts) can mock
 * their /api calls and check them at phone widths. Whether /dev-harness may be served at all is decided on the server by
 * `devHarnessAllowed` (lib/dev-harness.ts) in app/dev-harness/layout.tsx and middleware.ts. Keep this file a plain client page: splitting
 * it behind a server page broke its server render in production builds ("Element type is invalid", every screen fell back to client render).
 */
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime'
import { ColorLegend } from '@/components/ui/ColorLegend'
import DispatchDay from '@/components/schedule/DispatchDay'
import ScheduleMonth from '@/components/schedule/ScheduleMonth'
import { ScheduleShell } from '@/components/schedule/ScheduleToolbar'
import { scheduleTabs, type ScheduleView } from '@/lib/schedule-view'
import { lookStyle } from '@/lib/company-look'
import CustomerButtonCard from '@/components/admin/CustomerButtonCard'
import { notFound } from 'next/navigation'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { AddDormerButton, DormerDraftBanner } from '@/components/roof-measure/DormerControls'
import AreaMeasureClient from '@/components/area-measure/AreaMeasureClient'
import CrewGutterBlock from '@/components/crew/CrewGutterBlock'
import GutterMeasureClient from '@/components/area-measure/GutterMeasureClient'
import ExteriorMeasureClient from '@/app/ops/jobs/[id]/measure/ExteriorMeasureClient'
import YardMeasureCard from '@/components/area-measure/YardMeasureCard'
import { HARNESS_JOB_LAWN, HARNESS_YARD_ROWS } from '@/e2e/fixtures'
import { clientOrgProfile, resolveOrgProfile } from '@/lib/org-profile'
import { AREA_MEASURE_DEFAULTS } from '@/lib/area-measure'
import CompleteJobModal from '@/components/ops/CompleteJobModal'
import JobMaterialsCard from '@/components/ops/JobMaterialsCard'
import RecordHeader from '@/components/record/RecordHeader'
import LeadMore, { NewQuoteButton } from '@/components/leads/LeadMore'
import ContactLine from '@/components/customer-file/ContactLine'
import { ReminderDoneButton } from '@/components/reminders/ReminderDoneButton'
import NeedsYouList from '@/components/ops/NeedsYouList'
import FinishSetupCard from '@/components/today/FinishSetupCard'
import { buildFinishSetupItems } from '@/lib/finish-setup'
import CheckupsView from '@/components/checkups/CheckupsView'
import MoveFromJobber from '@/components/jobber-import/MoveFromJobber'
import MoveSignedDocuments from '@/components/signed-import/MoveSignedDocuments'
import { HARNESS_CHECKUPS, HARNESS_CHECKUP_PEOPLE, HARNESS_CHECKUP_TZ_LABEL } from '@/e2e/fixtures'
import { HARNESS_FLEET, HARNESS_CREW_FLEET } from '@/e2e/fixtures'
import { EquipmentScreen } from '@/components/equipment/EquipmentScreen'
import type { EquipmentData } from '@/lib/equipment-page-data'
import type { CrewFleetView } from '@/lib/equipment-logs-db'
import { HARNESS_JOB_CHECKLISTS, HARNESS_CREW_FLOW, HARNESS_CREW_FLOW_PROJECTS, HARNESS_CLOCK_STATE_FLOW, HARNESS_CLOCK_STATE_FLOW_IN, HARNESS_CREW_DAY, HARNESS_CREW_DAY_MONEY, HARNESS_CREW_DAY_PROJECTS, HARNESS_CREW_LOT, HARNESS_CREW_RUN_SHEETS, HARNESS_CLOCK_STATE, HARNESS_CLOCK_STATE_DAY, HARNESS_CLOCK_STATE_IN, HARNESS_TIME_WEEK } from '@/e2e/fixtures'
import JobClockCard from '@/components/time/JobClockCard'
import JobLaborCard from '@/components/ops/JobLaborCard'
import AfterPhotosSettingsCard from '@/components/service-plans/AfterPhotosSettingsCard'
import MyDayClock from '@/components/time/MyDayClock'
import TimeWeekClient from '@/components/time/TimeWeekClient'
import TimeClockSettingsCard from '@/components/time/TimeClockSettingsCard'
import CrewTimeSetup from '@/components/time/CrewTimeSetup'
import InstallAccountCard from '@/components/subs/InstallAccountCard'
import CompanyHolidaysCard from '@/components/subs/CompanyHolidaysCard'
import CrewDayCard from '@/components/subs/CrewDayCard'
import type { ClockState } from '@/components/time/useClock'
import type { TimeWeek } from '@/lib/time-tracking-db'
import SettingsBackLink from '@/components/admin/SettingsBackLink'
import AdminUsersPage from '@/app/admin/users/page'
import { PageHeader } from '@/components/ui/page-header'
import { TodayTop } from '@/components/today/TodayTop'
import { OperationsPulse } from '@/components/today/OperationsPulse'
import { TeamList } from '@/components/team/TeamList'
import { TodaysCrews } from '@/components/today/TodaysCrews'
import { quickCreateFor } from '@/lib/home-actions'
import { navContextFor } from '@/lib/nav-context'
import { visibleNav } from '@/lib/nav-config'
import TeamDirectory from '@/components/team/TeamDirectory'
import { HARNESS_DIRECTORY, HARNESS_BOARD, HARNESS_FIELD_DIRECTORY, HARNESS_FIELD_BOARD, HARNESS_SETTER_DIRECTORY, harnessTeamOf } from '@/e2e/team-fixtures'
import { todayTile } from '@/lib/today-cards'
import { buildNeedsYouList, buildNeedsYouStrip, foldRows, todayTeamBeside } from '@/lib/needs-you-strip'
import type { Queue, QueueItem } from '@/lib/today'
import type { HealthProblemCode } from '@/lib/data-health'
import { sortCrewRows, wallTime } from '@/lib/today-crews-view'
import { hoursLabel, sortTeam, teamStatusFor } from '@/lib/team-status'
import { dashboardCardByKey, type CardData as TodayCardData } from '@/lib/dashboard-cards'
import WhatsNewView from '@/components/WhatsNewView'
import { updatesFor, updateTabFrom, type UpdatesViewer } from '@/lib/product-updates'
import ConnectAiCard from '@/components/ai-connector/ConnectAiCard'
import AiChangeReview from '@/app/ai-changes/[id]/ReviewClient'
import AiChangesBatch, { type BatchItem as AiBatchItem } from '@/app/ai-changes/BatchClient'
import SupplierOrdersCard from '@/components/ops/SupplierOrdersCard'
import PurchaseOrdersCard from '@/components/ops/PurchaseOrdersCard'
import InsuranceClaimCard from '@/components/insurance/InsuranceClaimCard'
import InsuranceClaimsSettingsCard from '@/components/admin/InsuranceClaimsSettingsCard'
import JobReadyToPayBanner from '@/components/ops/JobReadyToPayBanner'
import ApplyPaymentModal from '@/components/ops/ApplyPaymentModal'
import JobInvoicesCard from '@/components/ops/JobInvoicesCard'
import JobPaymentsCard from '@/components/ops/JobPaymentsCard'
import SuppliersClient from '@/app/admin/suppliers/SuppliersClient'
import ContractSigningForm from '@/app/contracts/sign/[token]/CustomerSigningForm'
import ChangeOrderSigningForm from '@/app/change-orders/sign/[token]/CustomerSigningForm'
import SigningStatus from '@/components/signing/SigningStatus'
import SigningList from '@/components/signing/SigningList'
import SendDocumentFlow from '@/components/signing/SendDocumentFlow'
import WaitingForSignatureCard from '@/components/signing/WaitingForSignatureCard'
import SignerFlow from '@/components/signing/SignerFlow'
import { esignDisclosure } from '@/lib/signing/consent'
import CrewPhotoCapture from '@/app/crew/[token]/CrewPhotoCapture'
import JobProjectTools from '@/components/project-tools/JobProjectTools'
import SelectionClient from '@/components/selections/SelectionClient'
import { HARNESS_PUBLIC_SELECTION } from '@/e2e/fixtures'
import QueuedEditsNotice from '@/app/(canvass-app)/canvass/components/QueuedEditsNotice'
import SyncStatus from '@/app/(canvass-app)/canvass/components/SyncStatus'
import UnsentDoorsNotice from '@/app/(canvass-app)/canvass/components/UnsentDoorsNotice'
import { signOutOfThisPhone } from '@/lib/sign-out'
import MovedHostNotice, { type HandoffDeps } from '@/app/(canvass-app)/canvass/components/MovedHostNotice'
import { HARNESS_CONTRACT } from '@/e2e/fixtures'
import { DEFAULT_DOCUMENT_BRAND } from '@/lib/org-brand'
import { doorSaleCancelNotice, noticeOfCancellation } from '@/lib/contracts/terms'
import PayrollAttributionEditor from '@/components/payroll/PayrollAttributionEditor'
import OpsClient from '@/app/ops/OpsClient'
import OpsDashboardView from '@/components/ops/OpsDashboardView'
import ProjectsView from '@/components/projects/ProjectsView'
import IncentivesClient from '@/app/sisu/IncentivesClient'
import AdminIncentivesClient from '@/app/admin/sisu/incentives/AdminIncentivesClient'
import SisuHubNav from '@/app/admin/sisu/SisuHubNav'
import { HARNESS_INCENTIVES, HARNESS_MY_BADGES, harnessProjects, HARNESS_SISU_CONTEST, HARNESS_SISU_CONTESTS, HARNESS_SISU_STORE, HARNESS_SISU_STORE_MANAGE, HARNESS_EARN_WORK, HARNESS_POINTS_SETTINGS } from '@/e2e/fixtures'
import ContestBoardClient from '@/components/sisu/ContestBoardClient'
import ContestsClient from '@/components/sisu/ContestsClient'
import EarnPointsBox from '@/components/sisu/EarnPointsBox'
import PointsSettingsClient from '@/components/sisu/PointsSettingsClient'
import StoreClient from '@/components/sisu/StoreClient'
import StoreManageClient from '@/components/sisu/StoreManageClient'
import InsideSalesPage from '@/app/inside-sales/page'
import InstallScheduleClient from '@/app/ops/schedule/InstallScheduleClient'
import PartnerDetailClient from '@/app/referral-partners/[id]/PartnerDetailClient'
import ManageClient from '@/app/referral-partners/manage/ManageClient'
import ReferralPartnersClient from '@/app/referral-partners/ReferralPartnersClient'
import { HARNESS_OPS_DASHBOARD } from '@/e2e/fixtures'
import AppointmentsPage from '@/app/appointments/page'
import { HARNESS_OPS_JOBS,
  HARNESS_LOT_JOBS, harnessBoardDemo, HARNESS_WORK_ORDERS, HARNESS_WEEK, HARNESS_CUSTOMERS, HARNESS_PROFIT_ROWS, HARNESS_PROFIT_MANY } from '@/e2e/fixtures'
import WorkOrdersClient from '@/app/work-orders/WorkOrdersClient'
import CustomersPageClient from '@/components/customers/CustomersPageClient'
import { customerTiles } from '@/lib/customer-tiles'
import JobProfitTable from '@/components/admin/JobProfitTable'
import ProposalsPage from '@/app/proposals/page'
import ProposalBuilderPage from '@/app/proposals/builder/page'
import LeadsClient from '@/app/leads/LeadsClient'
import DealsView from '@/components/pipeline/DealsView'
import { PipelineFrame } from '@/components/pipeline/PipelineFrame'
import JobDetailClient from '@/app/ops/jobs/[id]/JobDetailClient'
import { HARNESS_JOB, HARNESS_JOB_0037 } from '@/e2e/fixtures'
import AnnouncementBanner from '@/components/AnnouncementBanner'
import AnnouncementsClient from '@/app/admin/announcements/AnnouncementsClient'
import BonusApprovalClient from '@/app/admin/bonuses/BonusApprovalClient'
import ContractModal from '@/components/contracts/ContractModal'
import ExploreClient from '@/app/reports/explore/ExploreClient'
import WeatherCard from '@/components/weather/WeatherCard'
import ReportsPage from '@/app/reports/page'
import LaborReportClient from '@/app/reports/labor/LaborReportClient'
import CoachingClient from '@/app/reports/coaching/CoachingClient'
import { ReportsTabs } from '@/components/reports/ReportsTabs'
import PayWeekClient from '@/components/payroll/PayWeekClient'
import PayYearClient from '@/components/payroll/PayYearClient'
import MyPayClient from '@/components/payroll/MyPayClient'
import DefaultPlansCard from '@/components/admin/DefaultPlansCard'
import SupportAccessCard from '@/components/admin/SupportAccessCard'
import SupportPlans from '@/app/support/SupportPlans'
import { ORG_FEATURE_KEYS as PLAN_HARNESS_KEYS, resolveOrgEntitlements as planHarnessEntitlements } from '@/lib/org-features'
import SupportBannerView from '@/components/support/SupportBannerView'
import { HARNESS_NEEDS_YOU, HARNESS_RUN_SHEET, HARNESS_DASHBOARD, HARNESS_CARD_DASHBOARD, HARNESS_OFFICE_DASHBOARD, HARNESS_MY_DAY, HARNESS_EMPTY_DASHBOARD, HARNESS_ROLE_OWNER, HARNESS_ROLE_OPS, HARNESS_ROLE_SALES, HARNESS_CHART_PROGRESS, HARNESS_CHART_DIVISIONS, HARNESS_DIVISIONS } from '@/e2e/fixtures'
import { cardFilterSupport, filterNoteFor, periodFreeLabel, filterSpan, parseDashboardFilters } from '@/lib/dashboard-filters'
import { buildPerfView } from '@/lib/financial-performance'
import JobSheetsEditor from '@/app/ops/jobs/[id]/sheets/JobSheetsEditor'
import DashboardClient from '@/app/dashboard/DashboardClient'
import CardDashboard from '@/components/dashboard/CardDashboard'
import DashboardCardsEditor from '@/components/dashboard/DashboardCardsEditor'
import RoleDashboard from '@/components/dashboard/RoleDashboard'
import UiKitHarness from '@/components/ui/UiKitHarness'
import Link from 'next/link'
import Nav from '@/components/Nav'
import CommissionStatementPage from '@/app/commissions/statement/[periodId]/page'
import { PathParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime'
import SettingsHub from '@/app/admin/SettingsHub'
import JobSetupClient from '@/app/admin/job-setup/JobSetupClient'
import CategoryField from '@/components/categories/CategoryField'
import CustomFieldsClient from '@/app/admin/custom-fields/CustomFieldsClient'
import CustomFieldsCard from '@/components/custom-fields/CustomFieldsCard'
import { HARNESS_BOARD_13, HARNESS_BOARD_13_OFFICE, HARNESS_BUILDERS_CLOSER, HARNESS_BUILDERS_OWNER } from '@/e2e/fixtures'
import BuildersView from '@/components/builders/BuildersView'
import LotJobCard from '@/components/ops/LotJobCard'
import CreateAddOnOpportunityButton from '@/components/customers/CreateAddOnOpportunityButton'
import PropertiesCard from '@/components/customer-file/PropertiesCard'
import DevelopmentBoard from '@/components/ops/DevelopmentBoard'
import CustomerDocumentsCard from '@/components/customer-file/CustomerDocumentsCard'
import { HARNESS_CUSTOM_FIELDS, HARNESS_PROPERTIES, HARNESS_CUSTOMER_DOCUMENTS } from '@/e2e/fixtures'
import type { CustomFieldDefinition } from '@/lib/custom-fields'
import type { Property } from '@/lib/properties'
import { visibleSettingsGroups } from '@/lib/settings-registry'
import { NeedsYouStrip } from '@/components/today/NeedsYouStrip'
import { StatTiles } from '@/components/ui/stat-tiles'
import { PageShell } from '@/components/ui/page-shell'
import { Button } from '@/components/ui/button'
import CustomerInfoCard from '@/components/customers/CustomerInfoCard'
import ContactActions from '@/components/customer/ContactActions'
import AccountCard from '@/components/customer-file/AccountCard'
import ReferralsSection from '@/components/ReferralsSection'
import FileHeader from '@/components/customer-file/FileHeader'
import QuickActionBox from '@/components/customer-file/QuickActionBox'
import { PropertyCard } from '@/components/customer-file/SideCards'
import ThreadPanel from '@/components/customer-file/ThreadPanel'
import FileSample from './FileSample'
import JobTabsSample from './JobTabsSample'
import { HARNESS_FILE_CTX, HARNESS_FILE_CTX_LAWN } from '@/e2e/fixtures'
import { HARNESS_QUEUES } from '@/e2e/fixtures'
import EmailBlastsPage from '@/app/admin/email-blasts/page'
import GeneralSettingsCard, { type GeneralSettingsValues } from '@/components/admin/GeneralSettingsCard'
import { DEFAULT_TIMEZONE } from '@/lib/timezone'
import JobCatchUpSettingsCard from '@/components/admin/JobCatchUpSettingsCard'
import DailyWelcomeSettingsCard from '@/components/admin/DailyWelcomeCard'
import { DailyWelcomeCard } from '@/components/DailyWelcome'
import SigningSettingsCard from '@/components/admin/SigningSettingsCard'
import CheckupSettingsCard from '@/components/admin/CheckupSettingsCard'
import CheckupBookingClient from '@/components/checkups/CheckupBookingClient'
import OrgFeaturesCard from '@/components/admin/OrgFeaturesCard'
import OrgProfileCard from '@/components/admin/OrgProfileCard'
import { INDUSTRY_PROFILES } from '@/lib/industry-profiles'
import SalesTaxCard from '@/components/admin/SalesTaxCard'
import TaxExemptionCard from '@/components/customer/TaxExemptionCard'
import PriceListCard from '@/components/customer/PriceListCard'
import ServicePlanTemplatesCard from '@/components/service-plans/ServicePlanTemplatesCard'
import ServicePlansCard from '@/components/service-plans/ServicePlansCard'
import VisitsBoard from '@/components/service-plans/VisitsBoard'
import AllWorkCalendar from '@/components/schedule/AllWorkCalendar'
import RemindButton from '@/components/reminders/RemindButton'
import ReadyToBill from '@/components/billing/ReadyToBill'
import HoursToBill from '@/components/billing/HoursToBill'
import JobHourlyCard from '@/components/billing/JobHourlyCard'
import CompanyLogoCard from '@/components/admin/CompanyLogoCard'
import HourlyBillingSettingsCard from '@/components/billing/HourlyBillingSettingsCard'
import CrewIncentivesSettingsCard from '@/components/admin/CrewIncentivesSettingsCard'
import CrewScoreboardCard from '@/components/crew/CrewScoreboardCard'
import { HARNESS_CREW_SCOREBOARD } from '@/e2e/fixtures'
import BillingView from '@/components/billing/BillingView'
import BillFinishedJobsSheet from '@/components/billing/BillFinishedJobsSheet'
import NewInvoiceButton from '@/components/billing/NewInvoiceButton'
import { moneyTiles } from '@/lib/billing-tiles'
import BatchDetailDialog from '@/components/billing/BatchDetailDialog'
import PortalBatchBody from '@/components/portal/PortalBatchBody'
import PortalShell from '@/components/portal/PortalShell'
import { HARNESS_BATCH_DOC } from '@/e2e/fixtures'
import CustomerInvoicesCard from '@/components/billing/CustomerInvoicesCard'
import PayClient from '@/components/pay/PayClient'
import DrawRequestView from '@/components/funding/DrawRequest'
import BackLink from '@/components/BackLink'
import InvoicePrintButton from '@/app/invoices/[invoiceId]/print/PrintButton'
import InvoicePaper from '@/components/invoices/InvoicePaper'
import { FACES, INVOICES, MASTER } from '@/e2e/invoice-fixtures'
import { batchPaper, invoicePaper } from '@/lib/invoice-paper'
import { harnessDraw } from '@/e2e/funding-fixtures'
import PortalHomeView from '@/components/portal/PortalHomeView'
import PortalSignIn from '@/components/portal/PortalSignIn'
import OnlinePaymentsCard from '@/components/admin/OnlinePaymentsCard'
import QuickBooksCard from '@/components/admin/QuickBooksCard'
import QuickBooksMappingCard from '@/components/admin/QuickBooksMappingCard'
import QuickBooksBackfillCard from '@/components/admin/QuickBooksBackfillCard'
import QuickBooksSetup from '@/components/admin/QuickBooksSetup'
import QuickBooksActivityCard from '@/components/admin/QuickBooksActivityCard'
import ProposalContentCard from '@/components/admin/ProposalContentCard'
import QuoteApprovalCard from '@/components/admin/QuoteApprovalCard'
import QuoteClient from '@/components/quotes/QuoteClient'
import QuoteLinkCard from '@/components/quotes/QuoteLinkCard'
import PriceApprovalCard from '@/components/quotes/PriceApprovalCard'
import QuotePriceLockCard from '@/components/admin/QuotePriceLockCard'
import QuoteMarginCard from '@/components/admin/QuoteMarginCard'
import QuickPricing from '@/components/proposals/QuickPricing'
import QuoteMarginPanel from '@/components/proposals/QuoteMarginPanel'
import FastStartSheet from '@/components/proposals/FastStartSheet'
import ProposalSnapshotHistory from '@/components/proposals/ProposalSnapshotHistory'
import type { QuoteView } from '@/lib/quotes/load'
import { saveRepStep } from '@/lib/soft-wash-rep-step'
import InvoiceOnlinePayments from '@/components/billing/InvoiceOnlinePayments'
import type { PayPageView } from '@/lib/online-payments/public'
import AppointmentFeedbackPage from '@/app/appointments/feedback/page'
import CloseFeedbackPage from '@/app/appointments/close-feedback/page'
import CrewPicker from '@/components/crew/CrewPicker'
import CrewDayList, { type CrewDayVisit } from '@/app/crew/day/[token]/CrewDayList'
import CustomerMessagesSettings from '@/components/admin/CustomerMessagesSettings'
import TextingSettings from '@/components/admin/TextingSettings'
import { TextCustomerDialog } from '@/components/customer/TextCustomer'
import CustomerMessagesCard from '@/components/customer/CustomerMessagesCard'
import LeadRoutingSettings from '@/components/admin/LeadRoutingSettings'
import LeadFormWithReferral from '@/components/LeadFormWithReferral'
import { MESSAGE_KINDS, describeMessages, quietHoursPhrase, readCustomerMessageSettings, sampleMessages } from '@/lib/customer-messages'

const HARNESS_MESSAGE_SETTINGS = readCustomerMessageSettings({ visitReminder: true, visitWindow: 'between 8 AM and 5 PM', visitDone: true, invoiceReminder: true })
const HARNESS_MESSAGE_SAMPLES = sampleMessages(
  { name: 'Precision Maintenance', phone: '(850) 443-0000', email: 'office@precision.test', website: 'precision.test', addressLine: '12 Main St, Crawfordville, FL 32327' },
  HARNESS_MESSAGE_SETTINGS,
  '2026-11-11',
  'Quote'
)
const HARNESS_MESSAGES_VIEW = {
  settings: HARNESS_MESSAGE_SETTINGS,
  describe: describeMessages(HARNESS_MESSAGE_SETTINGS),
  quiet: quietHoursPhrase(HARNESS_MESSAGE_SETTINGS),
  texting: true,
  blockers: ['The database needs an update before any email can go out (migration 202611120050).'],
  samples: Object.fromEntries(MESSAGE_KINDS.map((k) => [k, { subject: HARNESS_MESSAGE_SAMPLES[k].subject, html: HARNESS_MESSAGE_SAMPLES[k].html }])) as Record<(typeof MESSAGE_KINDS)[number], { subject: string; html: string }>,
}
import { phoneScreen } from './phone-screens'
import ContractUpload, { ContractFiles } from '@/components/ContractUpload'
import DealInspectionActions from '@/components/opportunities/DealInspectionActions'
import ItemPricingRules, { emptyRules, type RulesForm } from '@/components/admin/ItemPricingRules'
import PrintTasksView from '@/app/reminders/print/PrintTasksView'
import { HARNESS_CATCH_UP_JOBS, HARNESS_CATCH_UP_STUCK, HARNESS_VIEWER_ID } from '@/e2e/fixtures'

/**
 * PropertiesCard takes a new `initial` list as the truth (a page refresh hands one down). This page is a client component, so an inline
 * array literal is a NEW list on every render, and router.refresh() after a save re-rendered it and threw away what the card had just
 * loaded (the lots-link e2e flake: "Oak Ridge · 2 lots" appeared and vanished). Lists handed to PropertiesCard are module constants.
 */
const LOTS_LINK_INITIAL = [{ ...(HARNESS_PROPERTIES[1] as Property), label: null, customer_id: 'cust-3' }]
/**
 * The harness has no server, but a production build's router.refresh() re-mounts the screen (seen with `next start`), and the real page
 * would then hand down a fresh list from the database. This stands in for that server read: on a re-mount in the same window it reads the
 * list from the same address the card reads (mocked by the test); the first mount uses `initial`. A ref skips React's dev double effect.
 */
const harnessMounts: Record<string, number> = {}
function HarnessServerList({ id, initial, url, children }: { id: string; initial: Property[]; url: string; children: (list: Property[]) => ReactNode }) {
  const [list, setList] = useState(initial)
  const counted = useRef(false)
  useEffect(() => {
    if (counted.current) return
    counted.current = true
    harnessMounts[id] = (harnessMounts[id] ?? 0) + 1
    if (harnessMounts[id] < 2) return
    void fetch(url, { cache: 'no-store' })
      .then((r) => r.json())
      .then((d: { properties?: Property[] }) => { if (Array.isArray(d.properties)) setList(d.properties) })
      .catch(() => undefined)
  }, [id, url])
  return <>{children(list)}</>
}
const ONE_PROPERTY_C1 = [{ ...(HARNESS_PROPERTIES[1] as Property), label: null, customer_id: 'c1' }]
const THREE_LOTS = [1, 2, 3].map((n) => ({ ...(HARNESS_PROPERTIES[0] as Property), id: `lot-${n}`, label: null, community: 'Oak Ridge', lot: String(n), address_text: `Lot ${n}, Oak Ridge`, address_line1: `Lot ${n}, Oak Ridge`, notes: null, access_notes: null })) as Property[]
const LOTS_LINK_TOOLS = { developments: ['Oak Ridge'], trades: [], canCreateJobs: false, agreements: {}, canSendAgreement: false, canOpenBoard: false }
const ONE_PROPERTY_CUST2 = [{ ...(HARNESS_PROPERTIES[1] as Property), label: null, customer_id: 'cust-2' }]

function ItemPricingRulesHarness({ canSeeCosts }: { canSeeCosts: boolean }) {
  const [value, setValue] = useState<RulesForm>(() => ({ ...emptyRules(), breaks: [{ minQty: '10', price: '195' }], smallBelow: '5', smallPrice: '75', coverage: '475' }))
  return (
    <div className="mx-auto max-w-xl p-3">
      <ItemPricingRules value={value} onChange={setValue} unit="pallet" hasSizes={false} canSeeCosts={canSeeCosts} kitChoices={[{ id: 'k1', name: 'Starter fertilizer' }]} />
    </div>
  )
}

function GeneralSettingsHarness({ canEditBrand }: { canEditBrand: boolean }) {
  const [value, setValue] = useState<GeneralSettingsValues>({
    company_name: 'Harness Roofing & Exteriors',
    company_phone: '(555) 010-0100',
    company_email: 'office@example.test',
    company_address: '100 Main St\nSpringfield, ST 00000',
    brand_legal_name: 'Harness Roofing & Exteriors, LLC',
    brand_short_name: 'Harness',
    brand_website: 'example.test',
    brand_service_area: 'Springfield / Shelbyville, ST',
    timezone: DEFAULT_TIMEZONE,
    date_format: 'MM/DD/YYYY',
    currency: 'USD',
  })
  return (
    <div className="mx-auto max-w-2xl p-4">
      <h1 className="text-2xl font-bold mb-6" style={{ color: '#2c2c2a' }}>General Settings</h1>
      <GeneralSettingsCard value={value} onChange={(patch) => setValue((prev) => ({ ...prev, ...patch }))} canEditBrand={canEditBrand} saving={false} onSave={() => undefined} />
    </div>
  )
}

const HANDOFF_TARGET = 'https://crm.example.test/canvass'
const handoffDeps = (knocks: number, jobPhotos: number, reportPhotos: number, knocksNeedingAttention = 0): HandoffDeps => ({
  flush: async () => undefined,
  count: async () => ({ knocks, jobPhotos, reportPhotos, knocksNeedingAttention, photosUnreadable: false }),
})
const HANDOFF_PENDING = handoffDeps(3, 1, 1)
const HANDOFF_DONE = handoffDeps(0, 0, 0)
const HANDOFF_ATTENTION = handoffDeps(0, 0, 0, 2)

/** Customer portal (components/portal): a lawn customer with a visit, two invoices, a plan, a shared document, a card and a message. */
const HARNESS_PORTAL_COMPANY = { name: 'Precision Maintenance', phone: '850-443-9662', email: 'office@precision.test', logoHref: null }
const HARNESS_PORTAL_HOME = {
  customerName: 'Dana Whitfield',
  today: '2026-11-12',
  visits: { upcoming: [{ id: 'v1', date: '2026-11-17', service: 'Weekly lawn care', address: '2410 Crawfordville Hwy, Crawfordville FL', done: false }], recent: [{ id: 'v0', date: '2026-11-10', service: 'Weekly lawn care', address: null, done: true }] },
  invoices: [
    { id: 'i1', jobId: null, number: 'INV-26-00012', status: 'sent' as const, totalCents: 9500, balanceCents: 9500, issuedAt: '2026-11-10', dueAt: '2026-11-24' },
    { id: 'i2', jobId: null, number: 'INV-26-00009', status: 'paid' as const, totalCents: 9500, balanceCents: 0, issuedAt: '2026-10-10', dueAt: null },
  ],
  quotes: [{ id: 'q1', number: 'P-00042', title: 'Spring lawn and beds', address: '12 Maple Ct', totalCents: 180000, expiresAt: '2026-12-09', date: '2026-11-09' }],
  contracts: [{ id: 'c1', address: '2410 Crawfordville Hwy', totalCents: 420000, state: 'to_sign' as const, signUrl: '/contracts/sign/x', downloadUrl: null, date: '2026-11-09' }],
  documents: [{ id: 'd1', title: 'Service agreement with a rather long file name that must wrap on a phone.pdf', kind: 'document' as const, date: '2026-11-01' }],
  paperwork: [] as Array<{ id: string; title: string; href: string; date: string }>,
  jobs: [] as PortalHomeJobs,
  checkups: [] as Array<{ id: string; title: string; when: string; booked: boolean }>,
  plans: [{ id: 'p1', name: 'Weekly lawn care', address: '2410 Crawfordville Hwy', status: 'active' as const, schedule: 'Weekly Apr 1 – Oct 31', price: '$95.00 per visit', nextVisit: '2026-11-17', imageUrl: null, monthToMonthSince: null }],
  card: { available: true, label: 'Visa •••• 4242', autopay: true, expired: false },
  messages: [{ id: 'm1', fromCustomer: false, body: 'See you Tuesday!', date: '2026-11-09T12:00:00Z' }],
}

const HARNESS_LOGO = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="96" viewBox="0 0 300 96"><path d="M12 8l32 12v28c0 20-14 34-32 40C-6 82-20 68-20 48V20z" transform="translate(20 0) scale(.8)" fill="#b8892b"/><text x="80" y="42" font-family="Arial" font-weight="700" font-size="28" fill="#2c2c2a">MAPLE ST.</text><text x="80" y="72" font-family="Arial" font-size="18" fill="#2c2c2a">HOME CO.</text></svg>')}`
/** A roofing customer: job with progress, two crews (one close, one a week out), a balance, a checkup, a signed change order. */
type PortalHomeJobs = import('@/lib/portal/job-progress').PortalJob[]
const HARNESS_PORTAL_ROOFING_HOME = {
  ...HARNESS_PORTAL_HOME,
  customerName: 'Marcus Reed',
  visits: { upcoming: [], recent: [] },
  invoices: [{ id: 'i7', jobId: 'j1', number: 'INV-26-00031', status: 'sent' as const, totalCents: 1632500, balanceCents: 816250, issuedAt: '2026-11-10', dueAt: '2026-11-24' }],
  contracts: [],
  quotes: [],
  plans: [],
  card: null,
  documents: [{ id: 'p9', title: 'Front', kind: 'photo' as const, date: '2026-11-11' }],
  paperwork: [{ id: 'co1', title: 'Change order CO-001', href: '/api/files/signed/change-order/x', date: '2026-11-05' }, { id: 'r1', title: 'Inspection report', href: '/r/x', date: '2026-10-20' }],
  checkups: [{ id: 'k1', title: 'Checkup', when: '2027-05-14', booked: false }],
  jobs: [
    {
      id: 'j1',
      address: '1484 Maple Ridge Dr, Concord NC',
      quiet: false,
      stages: [
        { key: 'sold' as const, label: 'Signed', state: 'done' as const },
        { key: 'materials' as const, label: 'Materials ordered', state: 'done' as const },
        { key: 'scheduled' as const, label: 'Install scheduled', state: 'done' as const },
        { key: 'installed' as const, label: 'Installed', state: 'current' as const },
        { key: 'complete' as const, label: 'Complete', state: 'todo' as const },
      ],
      installs: [
        { label: 'Roof', when: { kind: 'day' as const, ymd: '2026-11-14' }, done: false, inProgress: false },
        { label: 'Gutters', when: { kind: 'week' as const, ymd: '2026-11-23' }, done: false, inProgress: false },
      ],
      money: { totalCents: 1632500, paidCents: 816250, balanceCents: 816250, paidInFull: false, financedThrough: null, contactAboutBalance: false },
    },
  ],
}
/** Upcoming visits with a job's install days: one exact day with a time window, one "Week of" (no time, no exact day), one service visit. */
const HARNESS_PORTAL_INSTALLS_HOME = {
  ...HARNESS_PORTAL_ROOFING_HOME,
  visits: {
    upcoming: [
      { id: 'job-w1', date: '2026-12-11', service: 'Roofing', address: '1484 Maple Ridge Dr, Concord NC', done: false, weekOf: null, window: '8:00 AM to 12:00 PM' },
      { id: 'v-plan', date: '2026-12-15', service: 'Gutter care', address: null, done: false },
      { id: 'job-w2', date: '2026-12-21', service: 'Gutters', address: '1484 Maple Ridge Dr, Concord NC', done: false, weekOf: '2026-12-21', window: null },
    ],
    recent: [],
  },
}

/** Online payments pay page (components/pay/PayClient.tsx): a service invoice, part payments + save card allowed. */
const HARNESS_PAY_VIEW: PayPageView = {
  kind: 'invoice',
  state: 'pay',
  company: { name: 'Precision Maintenance', phone: '555-201-3344', email: 'office@precision.test', logoHref: null },
  customerName: 'Pat Doe',
  invoice: { what: 'Weekly lawn care', dueAt: '2026-11-24', number: 'INV-26-00012', totalCents: 9500, balanceCents: 9500, payableCents: 9500, processingCents: 0 },
  allowPartial: true,
  minPartialCents: 100,
  bankPayments: true,
  canSaveCard: true,
  consentText: 'I authorize Precision Maintenance to charge this card for my service invoices when they are sent, until I ask them to stop.',
  cardOnFile: null,
}

/** Quote approval customer page (components/quotes/QuoteClient.tsx): a lawn quote with two options, one ticked to start. */
// Calculator-style items + margin bar (Precision's D.R. Horton list, costs as in their calculator). Module constants: stable identity.
const HARNESS_QP_ITEMS = [
  { id: 'c-pkg', name: 'D.R. Horton · Express plant package', unit: 'package', unit_price: 375, category: 'Plants', components: [{ itemId: 'c-3g', qty: 5 }, { itemId: 'c-1g', qty: 10 }, { itemId: 'c-inc', qty: 1 }, { itemId: 'c-ps', qty: 3 }] },
  { id: 'c-3g', name: '3-gallon plants', unit: 'each', unit_price: 33.5, category: 'Plants', cost_price: 9.1 },
  { id: 'c-1g', name: '1-gallon plants', unit: 'each', unit_price: 12.41, category: 'Plants', cost_price: 3.37 },
  { id: 'c-inc', name: 'Included 3-gallon plant', unit: 'each', unit_price: 36.81, category: 'Plants', cost_price: 10 },
  { id: 'c-ps', name: 'Pine straw bales', unit: 'bale', unit_price: 10, category: 'Plants', cost_price: 4 },
  { id: 'c-sod', name: 'Sod', unit: 'pallet', unit_price: 210, category: 'Sod', cost_price: 125, coverage_sqft: 475 },
  { id: 'c-pad', name: 'Pad (includes lot scrape)', unit: 'lot', unit_price: 650, category: 'Site work' },
]
const HARNESS_QP_LINES = [{ id: 'l1', pricebook_item_id: 'c-pkg', quantity: 1, line_total: 375, category: 'Plants' }]
/** The margin bar gets three sections (Site work has no cost) so the phone check sees the dial strip at its widest. */
const HARNESS_QP_MARGIN_LINES = [...HARNESS_QP_LINES, { id: 'l2', pricebook_item_id: 'c-sod', quantity: 2, line_total: 420, category: 'Sod' }, { id: 'l3', pricebook_item_id: 'c-pad', quantity: 1, line_total: 650, category: 'Site work' }]

const HARNESS_QUOTE_VIEW: QuoteView = {
  state: 'open',
  company: { name: 'Precision Maintenance', phone: '555-201-3344', email: 'office@precision.test', logoHref: null },
  customerName: 'Pat Doe',
  address: '12 Maple Ct',
  title: 'Spring lawn and beds',
  number: 'P-00042',
  scope: 'Weekly mowing, edging and bed cleanup.',
  hideLinePrices: true,
  price: { totalCents: 179760, discountCents: 0, taxRows: [{ label: 'Tax (7%)', cents: 11760 }], autoLines: [] },
  required: [{ id: 'r1', name: 'Mowing, edging and blowing (weekly)', description: 'April to October', quantity: 30, unit: 'visit' }],
  options: [
    { id: 'o1', name: 'Mulch refresh (6 yards)', description: 'Hardwood mulch, spread by hand', defaultOn: true },
    { id: 'o2', name: 'Driveway pressure wash', description: '', defaultOn: false },
  ],
  lines: [],
  tax: { kind: 'legacy', percent: 7 },
  discountPercent: 0,
  discountAmount: 0,
  depositMode: 'percent',
  depositPercent: 25,
  depositFixedCents: 0,
  terms: 'Work is scheduled within two weeks of approval. Weather may move a visit.',
  fingerprint: 'harness0',
  approval: null,
  recurring: [],
  recurringTerms: [],
  hasOneTime: true,
}

/** Same quote with a recurring service line (a plan template) shown apart from the one-time total, one of them optional. */
const HARNESS_QUOTE_RECURRING_VIEW: QuoteView = {
  ...HARNESS_QUOTE_VIEW,
  recurring: [
    { id: 'p1', name: 'Bi-weekly mowing', description: 'Mow, edge and blow', detail: '$45 per visit · Apr 1–Oct 31 · about 15 visits', optional: false, defaultOn: false },
    { id: 'p2', name: 'Monthly shrub trimming', description: '', detail: '$60 per visit · Apr 1–Oct 31 · about 7 visits', optional: true, defaultOn: false },
  ],
  recurringTerms: ['Billed after each visit. Cancel anytime.'],
  lines: [{ id: 'p1', line_total: 0, unit_price: 45, unit: 'visit', price_type: null, taxable: null, service_plan_template_id: 'tpl-1' }, { id: 'p2', line_total: 0, unit_price: 60, unit: 'visit', price_type: null, taxable: null, is_optional: true, optional_default_on: false, service_plan_template_id: 'tpl-2' }],
}

/** Door soft wash (16 CFR 429 notice, finger signature); `here` = signed on the rep's phone with the code setting on. */
const HARNESS_SOFTWASH_VIEW: QuoteView = {
  ...HARNESS_QUOTE_VIEW,
  title: 'Siding soft wash',
  number: 'P-00077',
  scope: '',
  required: [],
  options: [],
  hasOneTime: false,
  drawnSignature: true,
  recurring: [{ id: 'sw1', name: 'Siding soft wash', description: '', detail: '$300 · one wash on Tuesday, January 5, 2027 · due after the wash', optional: false, defaultOn: false }],
  recurringTerms: ['Due after the wash.'],
  lines: [{ id: 'sw1', line_total: 0, unit_price: 300, unit: 'visit', price_type: null, taxable: null, service_plan_template_id: 'tpl-sw' }],
  terms: 'Payment is due after the wash.',
  doorNotice: doorSaleCancelNotice({ transactionDate: '2026-12-21', cancelBy: '2026-12-24', sellerName: 'Harness Exteriors LLC', sellerAddress: ['1484 Main St', 'Concord, NC 28025'] }),
  inPerson: { disclosure: esignDisclosure({ name: 'Harness Exteriors', phone: '(704) 555-0100', email: 'office@harness.test' }), codeRequired: true },
}

/** Puts the rep's step in this tab before the quote page mounts (what "Sign here on my phone" does in the real sheet). */
function SoftWashHere({ look }: { look?: string }) {
  const token = 'harness-quote-token-harness-quote-token-ab'
  if (typeof window !== 'undefined') saveRepStep(token, { email: 'pat@example.test', phone: '7045559999', gps: null, sentTo: 'p•••@example.test' })
  return <QuoteClient token={token} view={{ ...HARNESS_SOFTWASH_VIEW, company: harnessFace(HARNESS_SOFTWASH_VIEW.company, look) }} />
}


/** Today (2026-12-22) as the server hands it over, per role: cards drawn by the real todayTile, the strip by buildNeedsYouStrip, team by teamStatusFor. */
/** The home screens' top, cut by the real menu rules (an owner; `lawn` = a service company with visits and its own Quotes row). */
const HARNESS_SHORTCUTS = [
  { key: 'schedule', href: '#', label: 'Schedule', line: 'jobs today', count: 5 }, { key: 'jobs', href: '#', label: 'Projects', line: 'Every job by stage', count: null },
  { key: 'quotes', href: '#', label: 'Quotes', line: 'Sent and waiting', count: null }, { key: 'invoices', href: '#', label: 'Invoices', line: 'unpaid', count: 4 },
  { key: 'customers', href: '#', label: 'Customers', line: 'Look anyone up', count: null }, { key: 'reports', href: '#', label: 'Reports', line: 'Your numbers in detail', count: null },
]
const HARNESS_EMPTY_ROLE: TodayCardData[] = [
  { kind: 'tile', key: 'win-rate', label: 'Win rate', display: 'percent', value: null, goal: null, unavailable: 'No deals closed yet this month' },
  { kind: 'tile', key: 'dollars-sold-month', label: 'Sold this month', display: 'money', value: 0, goal: null },
  { kind: 'tile', key: 'collected-month', label: 'Collected this month', display: 'money', value: 0, goal: null },
  { kind: 'goal', key: 'monthly-goal', label: 'Monthly goal', goalType: 'both', whose: 'company', dollars: { value: 0, goal: null }, sales: { value: 0, goal: null }, setHref: '#' },
  { kind: 'tile', key: 'profit-month', label: 'Profit and margin', display: 'money', value: 0, goal: null, ownersOnly: true, dialShare: null, parts: [{ key: 'sold', label: 'Price of finished jobs', value: 0, display: 'money' }, { key: 'cost', label: 'Job costs', value: 0, display: 'money' }] },
]

function harnessHome(lawn: boolean) {
  const profile = clientOrgProfile(resolveOrgProfile({ profile: { id: lawn ? 'lawn_landscape' : 'roofing' } }))
  const nav = visibleNav(navContextFor({ role: 'owner', superAdmin: true, fullAccess: true, permissionNames: new Set(), permsReady: true, jobProfit: true, features: { canvassing: !lawn, projectTools: lawn, quoteApproval: true, servicePlans: lawn, reminders: true }, profile }))
  return {
    dateLabel: 'Monday, Dec 21',
    greeting: 'Good afternoon, Evan.',
    quickCreate: quickCreateFor({ pages: nav.sections.flatMap((x) => [x.href, ...x.pages]), fullAccess: true, permissionNames: new Set(), quoteWord: profile.terms.proposal || 'Quote', visitWord: profile.terms.visit, visitEdit: lawn, tasks: true }),
  }
}

/** Data-health rows for the harness's Needs you list (made-up jobs). */
function harnessHealth() {
  const job = (jobId: string, jobNumber: string, codes: HealthProblemCode[]) => ({ kind: 'job' as const, jobId, jobNumber, status: 'sold', addressText: null, problems: codes.map((code) => ({ code, area: 'ops' as const, message: '', fixLabel: '', fixHref: '#', blocksPay: code === 'completed_no_costs' })) })
  return { generatedAt: '', count: 3, appointments: [], jobs: [job('j1', '26-0040', ['permit_pending', 'materials_not_ordered']), job('j2', '26-0031', ['completed_no_costs']), job('j3', '26-0044', ['crew_past_due'])] }
}

function harnessToday(role: 'owner' | 'office' | 'sales' | 'field' | 'service-owner' | 'crew', opts: { empty?: boolean; clear?: boolean; /** Enough overdue invoices and unsigned quotes that each folds into one row. */ busy?: boolean } = {}) {
  const lead = role === 'owner' || role === 'service-owner'
  const quiet = opts.empty || opts.clear || role === 'field' || role === 'crew'
  const strip = quiet ? [] : lead
    ? buildNeedsYouStrip({ overdueInvoices: { count: 2, href: '#' }, marginUnderTarget: { count: 1, href: '#' }, payApprovals: { count: 3, href: '#' }, aiDrafts: { count: 1, href: '#' } })
    : role === 'office' ? buildNeedsYouStrip({ overdueInvoices: { count: 2, href: '#' } }) : []
  const home = lead ? harnessHome(role === 'service-owner') : null
  const crews = opts.empty ? [] : sortCrewRows([
    { id: 'a', time: wallTime('07:00:00'), where: 'Golden Lot 18', crew: 'Site Crew A', pill: 'on_site' as const, href: '/ops/jobs/a' },
    { id: 'b', time: wallTime('08:00:00'), where: '1001 Long Ridge Name Road NW, Unit 12', crew: 'Landscape Crew A', pill: 'on_site' as const, href: '/ops/jobs/b' },
    { id: 'c', time: wallTime('10:30:00'), where: 'DR Horton Lot 42', crew: 'Cleaning Crew B', pill: 'scheduled' as const, href: '/ops/jobs/c' },
    { id: 'd', time: null, where: 'Pafford Lot 22', crew: 'No crew assigned', pill: 'needs_crew' as const, href: '/ops/jobs/d' },
  ]).map((r, i) => (opts.clear ? { ...r, pill: i === 0 ? ('on_site' as const) : ('done' as const), crew: r.crew === 'No crew assigned' ? 'Site Crew A' : r.crew } : r))
  const appointments = [
    { id: 'p', time: wallTime('13:00:00'), where: '12 Oak Street', crew: 'Inspection', pill: 'scheduled' as const, href: '/opportunities/p' },
    { id: 'q', time: wallTime('15:30:00'), where: '48 Maple Avenue', crew: 'Inspection', pill: 'scheduled' as const, href: '/opportunities/q' },
  ]
  const team = !opts.empty && (lead || role === 'office') ? sortTeam([
    { userId: '1', name: 'James Carter', role: 'Field Tech', status: teamStatusFor({ clock: { startedAt: '2026-12-21T12:00:00Z', where: 'Golden Lot 18' } }, new Date('2026-12-21T19:00:00Z'), DEFAULT_TIMEZONE), hours: '36h' },
    { userId: '2', name: 'Taylor Reed', role: 'Field Tech', status: teamStatusFor({ clock: { startedAt: '2026-12-21T13:00:00Z', where: 'Pafford Lot 12' } }, new Date('2026-12-21T19:00:00Z'), DEFAULT_TIMEZONE), hours: '41h' },
    { userId: '4', name: 'Amelia Duren', role: 'Sales Rep', status: teamStatusFor({ appointment: { startsAt: '2026-12-21T18:30:00Z', label: null } }, new Date('2026-12-21T19:00:00Z'), DEFAULT_TIMEZONE), hours: '' },
    { userId: '5', name: 'Casey Morgan', role: 'Office', status: teamStatusFor({ lastSeenAt: '2026-12-21T18:58:00Z' }, new Date('2026-12-21T19:00:00Z'), DEFAULT_TIMEZONE), hours: '' },
    ...['Jordan Rivera', 'Riley Brooks', 'Avery Quinn'].map((name, i) => ({ userId: `off-${i}`, name, role: 'Field Tech', status: teamStatusFor({ lastSeenAt: '2026-12-20T21:00:00Z' }, new Date('2026-12-21T19:00:00Z'), DEFAULT_TIMEZONE), hours: '' })),
  ]) : null
  const counts = opts.empty ? { on_site: 0, scheduled: 0, needs_crew: 0, done: 0 } : opts.clear ? { on_site: 1, scheduled: 0, needs_crew: 0, done: 3 } : { on_site: 2, scheduled: 1, needs_crew: 1, done: 0 }
  const schedule = role === 'crew' ? null : lead ? <OperationsPulse data={{ kind: 'pulse', key: 'operations-pulse', label: 'Schedule', rows: crews, total: crews.length, counts, ...(opts.empty ? { next: { day: '2026-12-28', line: 'Next: Monday, 2 jobs · 1 visit' } } : {}) }} />
    : role === 'field'
    ? <TodaysCrews rows={[]} total={0} empty="Your stops are on the map." link={{ label: 'Open Canvass', href: '/canvass' }} />
    : role === 'sales' ? <TodaysCrews rows={appointments} total={2} empty="No more appointments today." />
    : <TodaysCrews rows={crews} total={crews.length} link={{ label: 'Open schedule', href: '/ops/schedule' }} />
  const row = (id: string, title: string, detail: string, href: string, extra: Partial<QueueItem> = {}): QueueItem => ({ id, title, detail, href, ref: '', note: detail, ...extra })
  const queue = (id: string, title: string, items: QueueItem[], upcoming?: QueueItem[]): Queue => ({ id, title, count: items.length, empty: '', items, ...(upcoming ? { upcoming } : {}) })
  const soon = [row('r1', 'Call Pat Lee about the gutter quote', 'Tomorrow', '', { reminderId: 'r1' }), row('r2', 'Order dumpster for Golden Lot 18', 'Wed, Dec 23', '', { reminderId: 'r2' })]
  const queues: Queue[] = opts.empty || role === 'field' || role === 'crew' ? []
    : opts.clear ? [queue('reminders', 'Tasks', [], soon)]
    : role === 'sales' ? [queue('unsigned-proposals', 'Quotes', [row('q1', 'Cedar Homes', 'Sent 4 days ago', '/proposals/q1')]), queue('no-outcome', 'No outcome', [row('a1', '48 Maple Avenue', 'Friday 3:30 PM', '/opportunities/a1')])]
    : opts.busy ? [
      { ...queue('unpaid-invoices', 'Unpaid invoices', ([['i1', 'Cedar Homes', '$4,150.00', 19], ['i2', 'Lee Park', '$2,160.00', 12], ['i3', 'Harold Benson', '$1,900.00', 8], ['i4', 'Priya Raman', '$1,600.00', 3]] as const).map(([id, who, owed, late]) => row(id, who, `${owed} owed · ${late} days overdue`, `/invoices/${id}/print`, { overdue: true }))), overdue: 4, overdueCents: 981000, oldestDays: 19 },
      { ...queue('unsigned-proposals', 'Quotes', ([['q1', 'Dana Whitfield', 16], ['q2', 'Sam Ortiz', 9], ['q3', 'Jo Bennett', 4]] as const).map(([id, who, days]) => row(id, who, `Sent ${days} days ago`, `/proposals/${id}`))), oldestDays: 16 },
    ]
    : [queue('unpaid-invoices', 'Unpaid invoices', [row('i1', 'Cedar Homes', '$2,150.00 owed · 12 days overdue', '/invoices/i1/print', { overdue: true }), row('i2', 'Lee Park', '$2,160.00 owed · 5 days overdue', '/invoices/i2/print', { overdue: true })])]
  const needs = buildNeedsYouList({ queues, health: quiet || role === 'sales' ? null : harnessHealth(), names: new Map([['j1', 'Melony Carter'], ['j2', 'Dana Ruiz'], ['j3', 'Sam Pafford']]), strip, caps: { edit: true, billing: true }, now: new Date('2026-12-21T19:00:00Z'), waiting: role === 'sales' ? [{ id: 'n1', priority: 'needs_reply', title: 'Dana Ruiz', body: 'Can you confirm Thursday?', link_url: '/c/n1', created_at: '2026-12-19T15:00:00Z' }] : [] })
  const scheduleRows = role === 'sales' ? appointments.length : role === 'field' || role === 'crew' ? 0 : crews.length
  return (
    <PageShell>
      <HarnessLook preset="pearl_sage" />
      <TodayTop eyebrow="Monday, Dec 21" greeting="Good afternoon, Evan." quickCreate={home?.quickCreate} dashboardHref={role === 'crew' || role === 'field' ? null : '/dashboard'}
        setup={opts.empty ? <FinishSetupCard items={buildFinishSetupItems({ hasLogo: false, pricebookItems: 0, crews: 0, planTemplates: 0, hasPhone: false, hasEmail: false, servicePlansOn: true, customers: 0, goals: 0, users: 1, quotes: 0 })} /> : null}
        clock={role === 'crew' ? <MyDayClock /> : null} needs={needs}
        quiet={opts.empty ? null : { done: opts.clear ? counts.done : 0, next: lead || role === 'office' ? { label: 'Plan the schedule', href: '/ops/schedule' } : null }}
        needsFooter={<Link href="/reminders/print" className="inline-flex min-h-tap items-center text-ui-sm font-semibold text-ink underline underline-offset-4" data-print-tasks>Print tasks</Link>}
        schedule={schedule} team={team ? <TeamList people={team} limit={6} everyoneHref="/team" /> : null} weather={lead ? <WeatherCard visits={role === 'service-owner'} /> : null}
        teamBeside={todayTeamBeside({ rows: foldRows(needs.rows, needs.groups).length, upcoming: needs.upcoming.length, scheduleRows, ranges: lead })} />
    </PageShell>
  )
}

/** The menu marks the page you are on: tell it this harness screen is /ops. */
const AtOps = ({ children }: { children: React.ReactNode }) => <PathnameContext.Provider value="/ops">{children}</PathnameContext.Provider>

/** A house with a cornered run, a run across the back and a typed side. */
const HARNESS_GUTTERS = {
  soldFeet: 110,
  totals: { feet: 122, corners: 1, downspouts: 5 },
  runs: [
    { points: [{ lat: 30.17585, lng: -84.3751 }, { lat: 30.17585, lng: -84.37492 }, { lat: 30.17592, lng: -84.37492 }], typed: false, feet: 82, downspouts: 3, note: 'Back left corner, downspout into the drain' },
    { points: [{ lat: 30.17599, lng: -84.3751 }, { lat: 30.17599, lng: -84.37505 }], typed: false, feet: 16, downspouts: 1, note: null },
    { points: [], typed: true, feet: 24, downspouts: 1, note: 'Back porch' },
  ],
}

/** The customer screens' made-up company: a logo, and `?look=gold|navy` for its button color (nothing = near-black). */
const harnessColor = (look: string | undefined) => (look === 'gold' ? '#d4ad6d' : look === 'navy' ? '#1f3a5f' : '')
const harnessFace = <T extends object>(company: T, look: string | undefined) => ({ ...company, name: 'Maple Street Home', logoHref: HARNESS_LOGO, color: harnessColor(look) })

export default function Harness({ params, searchParams }: { params: { screen: string }; searchParams?: { who?: string; look?: string } & Record<string, string | undefined> }) {
  const [open, setOpen] = useState(true)

  switch (params.screen) {
    case 'print-tasks': {
      const people = [{ id: 'p-sam', full_name: 'Sam Rivera' }, { id: 'p-lee', full_name: 'Lee Park' }]
      const who = searchParams?.who ?? 'all'
      const task = (id: string, assigneeId: string, assigneeName: string, body: string, about: string | null) =>
        ({ id, assigneeId, assigneeName, body, about, dueOn: '2026-11-10', dueTime: null, durationMinutes: null, isPrivate: false })
      const rows = [
        task('t1', 'p-sam', 'Sam Rivera', 'Call about the gutter estimate before the crew leaves', 'Job 26-0040 · Pat Lee · 12 Oak Street, Concord'),
        task('t2', 'p-lee', 'Lee Park', 'Order drip edge', null),
      ].filter((r) => who === 'all' || r.assigneeId === who)
      const name = people.find((p) => p.id === who)?.full_name
      return <PrintTasksView whoValue={who} whoLabel={name ?? (who === 'mine' ? 'Mine' : 'Everyone')} allLabel="Everyone" when="open" people={people} today="2026-11-10" rows={rows as never} capped={false} />
    }
    case 'force-paid':
      return open ? (
        <CompleteJobModal variant="collect" jobId="job-1" remainingCents={123456} moneyRecorded canForce onClose={() => setOpen(false)} onConfirm={() => setOpen(false)} />
      ) : <p>closed</p>
    case 'contract-upload':
      return <div className="mx-auto max-w-3xl p-4"><ContractUpload opportunityId="opp-1" defaultPrice={16325.5} today="2026-12-26" /></div>
    case 'contract-waiting':
      return <div className="mx-auto max-w-3xl p-4"><ContractUpload opportunityId="opp-1" today="2026-12-26" waitingFile="A very long file name for the signed contract at 9 Oak Street final version.pdf" /></div>
    case 'contract-files':
      return <div className="mx-auto max-w-3xl p-4"><ContractFiles opportunityId="opp-1" recordedPrice={16325.5} canCorrect /></div>
    case 'sale-credit':
      return (
        <ContractModal
          isOpen
          onClose={() => undefined}
          opportunityId="opp-1"
          customerName="Pat Customer"
          customerEmail="pat@example.test"
          customerPhone="7045550100"
          projectAddress="12 Elm Street, Concord NC 28025"
          projectCost={16325}
        />
      )
    case 'lots':
      return (
        <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
          <h1 className="text-ui-xl font-bold text-ink">Maple Homes</h1>
          <PropertiesCard
            customerId="cust-1"
            initial={THREE_LOTS}
            ready
            canEdit
            accessNotes
            propertyFields={[]}
            builder
            canMeasure
            lots={{ developments: ['Oak Ridge', 'Pine Hollow'], trades: [{ slug: 'grading', label: 'Grading' }, { slug: 'sod', label: 'Sod' }], canCreateJobs: true, agreements: { 'oak ridge': { state: 'needed', signedYmd: null, requestId: null } }, canSendAgreement: true, canOpenBoard: true }}
          />
        </div>
      )
    case 'lots-link':
      // A builder with one plain property: the card is in its small "link" layout, which turns into the full card after lots are added.
      return (
        <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
          <h1 className="text-ui-xl font-bold text-ink">Maple Homes</h1>
          <HarnessServerList id="lots-link" initial={LOTS_LINK_INITIAL} url="/api/customers/cust-3/properties?all=1">
            {(list) => <PropertiesCard customerId="cust-3" initial={list} ready canEdit accessNotes propertyFields={[]} lots={LOTS_LINK_TOOLS} />}
          </HarnessServerList>
        </div>
      )
    case 'item-pricing-rules':
      return <ItemPricingRulesHarness canSeeCosts />
    case 'item-pricing-rules-office':
      return <ItemPricingRulesHarness canSeeCosts={false} />
    case 'lot-job':
      return (
        <div className="mx-auto max-w-3xl p-3">
          <LotJobCard jobId="j1" canEdit info={{ community: 'Oak Ridge', customerId: 'c1', agreement: { state: 'signed', signedYmd: '2026-11-30', requestId: 'r1' }, sendHref: null, po: null, poRequired: true, stage: 'done', stageIndex: 3, lotLine: 'Lot: Done · 1 of 1 crew done' }} />
        </div>
      )
    // The panel's GET /api/builders/[id] is mocked by the test (HARNESS_BUILDER_PANEL_OWNER / _CLOSER).
    case 'builders':
    case 'builders-closer':
      return (
        <div className="mx-auto flex max-w-[1600px] flex-col gap-4 p-4">
          <BuildersView list={params.screen === 'builders' ? HARNESS_BUILDERS_OWNER : HARNESS_BUILDERS_CLOSER} />
        </div>
      )
    case 'development-board-13':
      return (
        <div className="mx-auto max-w-6xl p-4">
          <DevelopmentBoard board={HARNESS_BOARD_13} customerId="" development="" />
        </div>
      )
    case 'development-board-13-detail-office':
      return (
        <div className="mx-auto max-w-6xl p-4">
          <DevelopmentBoard board={HARNESS_BOARD_13_OFFICE} customerId="c1" development="Legacy Oaks" />
        </div>
      )
    case 'development-board-13-detail':
      return (
        <div className="mx-auto max-w-6xl p-4">
          <DevelopmentBoard board={HARNESS_BOARD_13} customerId="c1" development="Legacy Oaks" />
        </div>
      )
    case 'development-board':
    case 'development-board-detail':
      return (
        <div className="mx-auto max-w-6xl p-4">
          <DevelopmentBoard
            customerId={params.screen === 'development-board-detail' ? 'c1' : ''}
            development={params.screen === 'development-board-detail' ? 'Oak Ridge' : ''}
            board={{
              truncated: false,
              total: 3,
              trades: [{ slug: 'grading', label: 'Grading' }, { slug: 'sod', label: 'Sod' }, { slug: 'landscaping', label: 'Landscaping' }, { slug: 'irrigation', label: 'Irrigation' }],
              agreements: { 'c1|oak ridge': { state: 'signed', signedYmd: '2026-11-30', requestId: 'r1' } },
              canSendAgreement: true,
              canEditPo: true,
              withMoney: true,
              canMakeJobs: true,
              canSchedule: true,
              landing: { ready: [{ propertyId: 'p1', label: 'Lot 14 · Oak Ridge', builder: 'Maple Homes', detail: 'Landscaping not scheduled', href: '/ops/jobs/j1' }], today: [], stuck: [], doneNotInvoiced: [{ propertyId: 'p3', label: 'Lot 3 · Pine Hollow', builder: 'Maple Homes', detail: 'All crews done, not invoiced', href: '/ops/jobs/j3' }] },
              lots: [
                { propertyId: 'p1', customerId: 'c1', customerName: 'Maple Homes', community: 'Oak Ridge', lot: '14', address: '120 Oak Ridge Dr', jobId: 'j1', po: null, poRequired: true, workCents: 125000, stage: 'in_progress', invoicedCents: null, nextTrade: 'sod', cells: { grading: { state: 'done', date: '2026-11-12', jobId: 'j1', workOrderId: null }, sod: { state: 'scheduled', date: '2026-11-20', jobId: 'j1', workOrderId: 'w-j1' }, landscaping: { state: 'not_scheduled', date: null, jobId: 'j1', workOrderId: 'w-j1' }, irrigation: { state: 'none', date: null, jobId: null, workOrderId: null } } },
                { propertyId: 'p2', customerId: 'c1', customerName: 'Maple Homes', community: 'Oak Ridge', lot: '15', address: '124 Oak Ridge Dr', jobId: null, po: null, poRequired: true, workCents: 0, stage: 'not_started', invoicedCents: null, nextTrade: null, cells: { grading: { state: 'none', date: null, jobId: null, workOrderId: null }, sod: { state: 'none', date: null, jobId: null, workOrderId: null }, landscaping: { state: 'none', date: null, jobId: null, workOrderId: null }, irrigation: { state: 'none', date: null, jobId: null, workOrderId: null } } },
                { propertyId: 'p3', customerId: 'c1', customerName: 'Maple Homes', community: 'Pine Hollow', lot: '3', address: '9 Pine Hollow Ln', jobId: 'j3', po: '4471', poRequired: true, workCents: 0, stage: 'done', invoicedCents: null, nextTrade: null, cells: { grading: { state: 'done', date: '2026-11-02', jobId: 'j3', workOrderId: null }, sod: { state: 'none', date: null, jobId: null, workOrderId: null }, landscaping: { state: 'none', date: null, jobId: null, workOrderId: null }, irrigation: { state: 'none', date: null, jobId: null, workOrderId: null } } },
              ],
            }}
          />
        </div>
      )
    case 'deal-inspection':
      return (
        <div className="mx-auto max-w-xl space-y-4 p-3">
          <div className="rounded-xl border border-blue-200 bg-blue-50 p-4">
            <p className="text-base font-semibold text-blue-800">Inspection Needed</p>
            <DealInspectionActions dealId="deal-1" stepWord="inspection" bookedLabel={null} canSchedule blockedReason={null} submitHref="/appointments/feedback?lead_id=l1" submitLabel="Submit results" rescheduleHref={null} />
          </div>
          <div className="rounded-xl border border-blue-200 bg-blue-50 p-4">
            <p className="text-base font-semibold text-blue-800">Inspection Scheduled</p>
            <DealInspectionActions dealId="deal-2" stepWord="inspection" bookedLabel="Thu, Dec 4 at 9:00 AM" canSchedule blockedReason={null} submitHref="/appointments/feedback?lead_id=l2" submitLabel="Submit results" rescheduleHref="/appointments?reschedule=a1" />
          </div>
        </div>
      )
    case 'checkups':
      return (
        <>{harnessLook(searchParams)}<CheckupsView enabled assigned loadError={searchParams?.fail === '1'} today="2026-11-09" people={HARNESS_CHECKUP_PEOPLE} tzLabel={HARNESS_CHECKUP_TZ_LABEL} sections={[{ id: 'overdue', title: 'Due now', rows: (searchParams?.rows === '0' || searchParams?.fail === '1' ? [] : HARNESS_CHECKUPS) as never }, { id: 'soon', title: 'Coming up', rows: [] }]} /></>
      )
    case 'finish-setup':
      return (
        <div className="p-3">
          <FinishSetupCard items={buildFinishSetupItems({ hasLogo: true, pricebookItems: 0, crews: 0, planTemplates: 0, hasPhone: false, hasEmail: true, servicePlansOn: true, customers: 3, goals: 0, users: 1, quotes: 0 })} />
        </div>
      )
    case 'admin-users':
      return <AdminUsersPage />
    case 'needs-you':
      return <div className="p-3"><NeedsYouList report={HARNESS_NEEDS_YOU as never} canFixPayPlans /></div>
    case 'materials-costs':
      return <div className="p-3"><JobMaterialsCard jobId="job-1" userRole="admin" title="Materials" /></div>
    case 'supplier-orders':
      return <div className="p-3"><SupplierOrdersCard jobId="job-1" /><PurchaseOrdersCard jobId="job-1" /></div>
    case 'insurance-claim':
      return (
        <div className="flex flex-col gap-4 p-3">
          <InsuranceClaimCard jobId="job-1" stage="job_complete" canEdit />
          <InsuranceClaimsSettingsCard />
        </div>
      )
    case 'purchase-orders':
      return <div className="p-3"><PurchaseOrdersCard jobId="job-1" /></div>
    case 'purchase-orders-sold':
      return <div className="p-3"><PurchaseOrdersCard jobId="job-sold" /></div>
    case 'invoice-payment':
      return <ApplyPaymentModal invoiceId="inv-1" onClose={() => {}} onApplied={() => {}} />
    case 'invoice-void':
      return <div className="p-3"><JobInvoicesCard jobId="job-1" saleAmount={16325} /></div>
    case 'job-payments':
      return <div className="p-3"><JobPaymentsCard jobId="job-1" saleAmount={16325} /></div>
    case 'pay-banners': {
      const summary = { payments: [], collected_cents: 1632500, collected_dollars: 16325, sale_amount_cents: 1632500, sale_amount_dollars: 16325, remaining_cents: 0, remaining_dollars: 0, payment_count: 3, paid_in_full: true, paid_by_payments: true } as never
      return (
        <div className="p-3">
          <JobReadyToPayBanner status="scheduled" paymentSummary={summary} saleAmount={16325} canViewBilling onMarkJobComplete={() => undefined} />
        </div>
      )
    }
    case 'settings-section':
      // The shell of /admin/s/<page> (app/admin/s/[section]/page.tsx) around one of its cards.
      return (
        <main className="mx-auto max-w-3xl px-4 py-4 sm:px-6">
          <SettingsBackLink />
          <PageHeader title="Quotes & signing" subtitle="Quote links and deposits." />
          <div className="flex flex-col gap-4">
            <div id="quotes" className="flex scroll-mt-4 flex-col gap-4"><QuoteApprovalCard /></div>
          </div>
        </main>
      )
    case 'suppliers-admin':
      return <SuppliersClient />
    case 'email-blasts':
      return <EmailBlastsPage />
    case 'customer-button-settings':
      return <div className="mx-auto max-w-2xl p-4"><CustomerButtonCard initial={harnessColor(searchParams?.look)} /></div>
    case 'contract-signing':
      return <ContractSigningForm contract={HARNESS_CONTRACT as never} token="tok" brand={{ ...DEFAULT_DOCUMENT_BRAND, name: 'Maple Street Home', legalName: 'Maple Street Home LLC', legalNameUpper: 'MAPLE STREET HOME LLC', addressLine: '12 Main Street, Concord, NC 28025', phone: '704-555-0100', email: 'office@acme.test' }} logoHref={HARNESS_LOGO} color={harnessColor(searchParams?.look)} cancellationNotice={noticeOfCancellation('2026-11-06T15:00:00Z', DEFAULT_DOCUMENT_BRAND, DEFAULT_TIMEZONE)} />
    case 'signer-flow':
      return (
        <SignerFlow
          token="tok" title="Lease agreement" companyName="Acme Roofing" phone="704-555-0100" email="office@acme.test" logoHref={HARNESS_LOGO} color={harnessColor(searchParams?.look)} signerName="Olive Owner" roleLabel="Owner" waitingFor={null} alreadySigned={false} completed={false} declineEnabled
          consent={esignDisclosure({ name: 'Acme Roofing', phone: '555-0100', email: 'office@acme.test' })}
          fields={[
            { id: 'f1', roleKey: 'owner', kind: 'signature', page: 0, x: 0.1, y: 0.3, w: 0.4, h: 0.06, required: true, mine: true, roleLabel: 'Owner' },
            { id: 'f2', roleKey: 'owner', kind: 'date', page: 0, x: 0.6, y: 0.3, w: 0.25, h: 0.04, required: true, mine: true, roleLabel: 'Owner' },
            { id: 'f3', roleKey: 'tenant', kind: 'signature', page: 0, x: 0.1, y: 0.5, w: 0.4, h: 0.06, required: true, mine: false, roleLabel: 'Tenant' },
          ]}
        />
      )
    case 'change-order-signing':
      return <ChangeOrderSigningForm changeOrder={{ co_number: 'CO-1', description: 'Replace 3 sheets of rotten decking at the rear slope. Add 40 LF of drip edge.', customer_print_name: 'Pat Customer', updated_total: 16825, updated_remaining: 8662.5, original_amount: 16325, address: '12 Elm Street, Concord NC 28025' }} token="tok" companyName="Acme Roofing" phone="704-555-0100" email="office@acme.test" logoHref={HARNESS_LOGO} color={harnessColor(searchParams?.look)} />
    case 'change-order-signing-consent':
      return <ChangeOrderSigningForm changeOrder={{ co_number: 'CO-1', description: 'Replace 3 sheets of rotten decking at the rear slope.', customer_print_name: 'Pat Customer', updated_total: 16825, updated_remaining: 8662.5, original_amount: 16325, address: '12 Elm Street, Concord NC 28025' }} token="tok" companyName="Acme Roofing" phone="704-555-0100" email="office@acme.test" logoHref={HARNESS_LOGO} color={harnessColor(searchParams?.look)} consent={esignDisclosure({ name: 'Acme Roofing', phone: '555-0100', email: 'office@acme.test' })} declineEnabled />
    case 'signing-status':
      return (
        <div className="p-3">
          <SigningStatus kind="change-order" id="co-1" />
        </div>
      )
    case 'crew-capture-themed':
      return <CrewPhotoCapture token="tok" tradeLabel="Roofing" addressText="12 Elm Street, Concord NC 28025" jobNumber="26-0042" initialCounts={{ final_front: 1 }} brand={DEFAULT_DOCUMENT_BRAND} runSheet={HARNESS_CREW_RUN_SHEETS['job-grade-1']} lookVars={lookStyle({ preset: 'precision' })} />
    case 'crew-capture':
      return <CrewPhotoCapture token="tok" tradeLabel="Roofing" addressText="12 Elm Street, Concord NC 28025" jobNumber="26-0042" initialCounts={{ final_front: 1 }} brand={DEFAULT_DOCUMENT_BRAND} />
    case 'payroll-attribution':
      return (
        <div className="p-3">
          <PayrollAttributionEditor opportunityId="opp-1" canEdit initial={{ opportunity_id: 'opp-1', setter_user_id: 'u2', closer_user_id: 'u1', setter_name: 'Stevo Potts', closer_name: 'Nathan Hall' }} />
        </div>
      )
    case 'projects':
      return <>{harnessLook(searchParams)}<ProjectsView {...(harnessProjects(searchParams?.who) as unknown as React.ComponentProps<typeof ProjectsView>)} /></>
    case 'sisu-contest':
      return <div className="min-h-screen bg-surface-subtle"><div className="mx-auto max-w-5xl p-4"><ContestBoardClient contestId="c1" initial={HARNESS_SISU_CONTEST as unknown as React.ComponentProps<typeof ContestBoardClient>['initial']} /></div></div>
    case 'sisu-contests':
      return <div className="min-h-screen bg-surface-subtle"><div className="mx-auto max-w-7xl p-4"><ContestsClient initial={HARNESS_SISU_CONTESTS as unknown as React.ComponentProps<typeof ContestsClient>['initial']} /></div></div>
    case 'sisu-store':
      return <div className="min-h-screen bg-surface-subtle"><div className="mx-auto max-w-5xl p-4"><HarnessLook /><StoreClient initial={HARNESS_SISU_STORE as unknown as React.ComponentProps<typeof StoreClient>['initial']} /></div></div>
    case 'sisu-store-empty':
      return <div className="min-h-screen bg-surface-subtle"><div className="mx-auto max-w-5xl p-4"><HarnessLook /><StoreClient initial={{ ...(HARNESS_SISU_STORE as unknown as Extract<React.ComponentProps<typeof StoreClient>['initial'], { available: true }>), items: [], mine: [], activity: [], canGet: null, earn: [], next: null, points: { balance: 0, held: 0, available: 0, history: [] }, canEditItems: false }} /></div></div>
    case 'sisu-store-manage':
      return <div className="min-h-screen bg-surface-subtle"><div className="mx-auto max-w-3xl p-4"><HarnessLook /><StoreManageClient initial={HARNESS_SISU_STORE_MANAGE as unknown as React.ComponentProps<typeof StoreManageClient>['initial']} /></div></div>
    case 'admin-incentives': // the frame of app/admin/sisu/layout.tsx and incentives/page.tsx
      return (
        <>{harnessLook(searchParams)}<div className="min-h-screen bg-surface-subtle text-ink">
          <Nav />
          <div className="mx-auto max-w-7xl px-4 py-8 max-sm:py-3">
            <SettingsBackLink className="mb-3" />
            <div className="mb-6 max-sm:mb-3"><h1 className="look-h1 text-ui-title text-ink">Sisu program</h1></div>
            <SisuHubNav />
            <div className="mt-6 max-sm:mt-3">
              <AdminIncentivesClient currentUserId="u1" initialTab={searchParams?.tab === 'badges' || searchParams?.tab === 'prizes' ? searchParams.tab : 'heats'} />
            </div>
          </div>
        </div></>
      )
    case 'incentives':
      return <IncentivesClient {...(HARNESS_INCENTIVES as unknown as React.ComponentProps<typeof IncentivesClient>)} />
    case 'sisu-badges': // My Sisu with a trophy case: earned, hand-given and still to get
      return <IncentivesClient {...({ ...HARNESS_INCENTIVES, activeSpiffs: [], earnedBadges: HARNESS_MY_BADGES } as unknown as React.ComponentProps<typeof IncentivesClient>)} />
    case 'sisu-my-points': // My Sisu for an owner with no goal and no heat: the points box, the goal link, what a heat is
      return <IncentivesClient {...(HARNESS_INCENTIVES as unknown as React.ComponentProps<typeof IncentivesClient>)} profile={{ ...HARNESS_INCENTIVES.profile, role: 'owner' } as unknown as React.ComponentProps<typeof IncentivesClient>['profile']} goal={null} activeSpiffs={[]}
        points={<EarnPointsBox balance={{ available: 440, held: 200 }} earn={[]} work={{ ...HARNESS_EARN_WORK, earns: false } as React.ComponentProps<typeof EarnPointsBox>['work']} />} />
    case 'sisu-store-work':
      return <div className="min-h-screen bg-surface-subtle"><div className="mx-auto max-w-5xl p-4"><HarnessLook /><StoreClient initial={{ ...HARNESS_SISU_STORE, work: HARNESS_EARN_WORK } as unknown as React.ComponentProps<typeof StoreClient>['initial']} /></div></div>
    case 'admin-sisu-points': // the frame of app/admin/sisu/layout.tsx
      return (
        <>{harnessLook(searchParams)}<div className="min-h-screen bg-surface-subtle text-ink">
          <Nav />
          <div className="mx-auto max-w-7xl px-4 py-8 max-sm:py-3">
            <SisuHubNav showPoints />
            <div className="mt-6 max-sm:mt-3"><PointsSettingsClient initial={HARNESS_POINTS_SETTINGS as unknown as React.ComponentProps<typeof PointsSettingsClient>['initial']} /></div>
          </div>
        </div></>
      )
    case 'inside-sales':
      return <InsideSalesPage />
    case 'ops-schedule':
      // A company without service plans (no Visits / All work tabs).
      return <HarnessSchedule current="board" q={searchParams}><InstallScheduleClient today={searchParams?.today} /></HarnessSchedule>
    case 'ops-schedule-readonly':
      return <HarnessSchedule current="board" canEdit={false} q={searchParams}><InstallScheduleClient today={searchParams?.today} canEdit={false} /></HarnessSchedule>
    case 'schedule-month': {
      // The harness's own "today" (`?today=` pins it for the phone tests); real pages get the company's day from the server.
      const d = new Date()
      const today = searchParams?.today ?? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      return <HarnessSchedule current="calendar" q={searchParams}><ScheduleMonth today={today} visitsOn={false} canEdit canViewCosts={false} canViewBilling={false} /></HarnessSchedule>
    }
    case 'referral-partner':
      return <PartnerDetailClient partnerId="rp1" types={[{ id: 't1', name: 'Realtor' }, { id: 't2', name: 'Adjuster' }]} reps={[{ id: 'u1', full_name: 'Sam Closer' }]} />
    case 'referral-partners-manage':
      return <ManageClient reps={[{ id: 'u1', full_name: 'Sam Closer' }]} />
    case 'referral-partners':
      return <ReferralPartnersClient types={[{ id: 't1', name: 'Realtor' }, { id: 't2', name: 'Adjuster' }]} canManage />
    case 'ops-dashboard':
      return <>{harnessLook(searchParams)}<OpsDashboardView {...(HARNESS_OPS_DASHBOARD as unknown as React.ComponentProps<typeof OpsDashboardView>)} {...(searchParams?.needs ? needsEdge(searchParams.needs) : {})} /></>
    case 'ops-board':
      return <AtOps><OpsClient initialJobs={HARNESS_OPS_JOBS as never} orgId="org-1" canViewProfitability canViewCompanyTotals canViewJobBilling viewerId={HARNESS_VIEWER_ID} jobOwners={{ people: [{ id: HARNESS_VIEWER_ID, name: 'Dana Harness' }], defaultOwnerId: HARNESS_VIEWER_ID }} canEditJobs canEditCustomer timeZone={DEFAULT_TIMEZONE} /></AtOps>
    case 'ops-board-demo':
      // Realistic jobs in the Pearl & Sage look; ?n= how many (0, 1, 200), ?money=0 = a person without company-money access, ?look=none = plain.
      return <BoardDemo />
    case 'ops-board-checklist':
      // The job panel with its Checklist tab (mocked /api/ops/jobs/[id]/checklist).
      return <OpsClient initialJobs={HARNESS_OPS_JOBS as never} orgId="org-1" canViewProfitability canViewCompanyTotals canViewJobBilling viewerId={HARNESS_VIEWER_ID} jobOwners={{ people: [{ id: HARNESS_VIEWER_ID, name: 'Dana Harness' }], defaultOwnerId: HARNESS_VIEWER_ID }} canEditJobs canEditCustomer timeZone={DEFAULT_TIMEZONE} checklists />
    case 'ops-board-lots':
      return <AtOps><OpsClient initialJobs={HARNESS_LOT_JOBS as never} orgId="org-1" canViewProfitability canViewCompanyTotals timeZone={DEFAULT_TIMEZONE} /></AtOps>
    case 'catch-up-board':
      return (
        <OpsClient
          initialJobs={HARNESS_CATCH_UP_JOBS.map((j, i) => (i === 3 ? { ...j, owner_user_id: HARNESS_VIEWER_ID } : j)) as never}
          orgId="org-1"
          canViewProfitability={false}
          catchUp={{ enabled: true, stuckDays: 7, viewerId: HARNESS_VIEWER_ID }}
          viewerId={HARNESS_VIEWER_ID}
          jobOwners={{ people: [{ id: HARNESS_VIEWER_ID, name: 'Dana Harness' }], defaultOwnerId: null }}
          canEditJobs
          timeZone={DEFAULT_TIMEZONE}
        />
      )
    case 'ops-board-long':
      // Very long names and addresses (phone check: wrap, never overflow).
      return <AtOps><OpsClient initialJobs={HARNESS_OPS_JOBS.map((j, i) => ({ ...j, address_text: '40219 Northwest Charlotte Harbor Boulevard Extension, Apartment 14B, Huntersville, North Carolina 28078', customer: { ...j.customer, name: i % 2 ? 'Bartholomew Maximilian Featherstonehaugh-Worthington III and Family Trust' : 'Wolfeschlegelsteinhausenbergerdorff Homeowners Association' }, sale_amount: 1234567.89 })) as never} orgId="org-1" canViewProfitability canViewCompanyTotals viewerId={HARNESS_VIEWER_ID} jobOwners={{ people: [], defaultOwnerId: HARNESS_VIEWER_ID }} canEditJobs timeZone={DEFAULT_TIMEZONE} /></AtOps>
    case 'catch-up-job':
    case 'catch-up-job-v2': {
      // Two names, one page since the job page v2 cutover: catch-up-job keeps the 26-0042 fixture.
      const v2 = params.screen === 'catch-up-job-v2'
      return (
        <JobDetailClient
          initialJob={(v2 ? HARNESS_JOB_0037 : HARNESS_JOB) as never}
          catchUp={HARNESS_CATCH_UP_STUCK as never}
          paymentMethod="finance"
          userRole="operations"
          canViewProfitability={false}
          canEditJobs
          canDeleteProductionJob={false}
          canViewJobBilling={false}
          canEditPayrollAttribution={false}
          canEditFinancialSource={false}
          financialSourceProposalOptions={[]}
          changeOrdersSection={null}
        />
      )
    }
    case 'daily-welcome':
      return (
        <DailyWelcomeCard
          open
          onOpenChange={() => undefined}
          company={{ name: 'Example Exteriors Co', logoHref: null }}
          welcome={{ today: '2026-12-18', greeting: 'Good morning', firstName: 'Nathan', dateLabel: 'Friday, December 18, 2026', quote: { text: 'Whatever you find to do with your hands, do it with all your might.' } }}
        />
      )
    case 'daily-welcome-settings':
      return (
        <div className="mx-auto max-w-2xl p-4">
          <DailyWelcomeSettingsCard initialEnabled />
        </div>
      )
    case 'catch-up-settings':
      return (
        <div className="mx-auto max-w-2xl p-4">
          <JobCatchUpSettingsCard initial={{ enabled: false, stuckDays: 7, canEdit: true }} />
        </div>
      )
    case 'signing-settings':
      return (
        <div className="mx-auto max-w-2xl p-4">
          <SigningSettingsCard />
        </div>
      )
    case 'checkup-booking-page':
      // The customer's booking link page (/book/<token>) for a lawn company: times come from the mocked /api/book/<token>.
      return <CheckupBookingClient token="harness-token" state={{ state: 'open', address: '12 Oak St, Concord NC 28025', title: '6-month inspection' }} company={{ name: 'Summit Lawn Care', phone: '704-555-0100', logoHref: null }} />
    case 'checkup-booking-booked':
      return <CheckupBookingClient token="harness-token" state={{ state: 'booked', address: '12 Oak St, Concord NC 28025', title: '6-month inspection', booked: { date: '2027-01-05', start: '10:00', end: '10:30' } }} company={{ name: 'Summit Lawn Care', phone: '704-555-0100', logoHref: null }} />
    case 'checkup-settings':
      return (
        <div className="mx-auto max-w-2xl p-4">
          <CheckupSettingsCard
            initial={{ enabled: false, inspectionMonths: [6, 12], touchEveryMonths: 12, assigneeUserId: 'u-nathan', canEdit: true }}
            users={[{ id: 'u-nathan', name: 'Nathan Hall' }, { id: 'u-andrew', name: 'Andrew Waltz' }]}
          />
        </div>
      )
    case 'org-features':
      return (
        <div className="mx-auto max-w-2xl p-4">
          <OrgFeaturesCard initial={{ aiTasks: false, canvassing: false, insurance: false, roofMeasure: true, incentives: false, stormAlerts: false, canvassRoofAge: false, canvassWeather: false, canvassSolar: false, squaresPricing: true, servicePlans: true, softWash: false, equipment: false, inventory: false, timeTracking: false, hourlyBilling: false, projectTools: false, fundingPlan: false, tradePapers: false, tradeBills: false, masterInvoices: false, onlinePayments: false, quickbooks: false, customerMessages: false, texting: false, aiConnector: false, aiConnectorWrites: false, aiInsights: false, customerPortal: false, quoteApproval: false, areaMeasure: false, reminders: false, materialOrdering: true, gutterMeasure: false, payroll: true, jobCosts: true, fullReports: true }} />
        </div>
      )
    case 'org-features-plan': {
      // A plan that leaves out Service plans and Texting: those rows show "Not in your plan" with no switch.
      const entitled = { ...planHarnessEntitlements(null), servicePlans: false, texting: false }
      const initial = Object.fromEntries(PLAN_HARNESS_KEYS.map((k) => [k, entitled[k] && k === 'canvassing'])) as Record<(typeof PLAN_HARNESS_KEYS)[number], boolean>
      return (
        <div className="mx-auto max-w-2xl p-4">
          <OrgFeaturesCard initial={initial} entitled={entitled} />
        </div>
      )
    }
    case 'support-plans': {
      const all = planHarnessEntitlements(null)
      return (
        <div className="mx-auto max-w-3xl p-4">
          <SupportPlans
            companies={[
              { orgId: 'o1', name: 'Summit Lawn Care', profileId: 'lawn_landscape', profileLabel: 'Lawn & landscape', entitlements: { ...all, quickbooks: false, texting: false }, switches: {}, unrestricted: false, aiTraining: true },
              { orgId: 'o2', name: 'Acme Roofing', profileId: 'roofing', profileLabel: 'Roofing', entitlements: all, switches: {}, unrestricted: true, aiTraining: false },
            ]}
          />
        </div>
      )
    }
    case 'org-profile':
      return (
        <div className="mx-auto max-w-2xl p-4">
          <OrgProfileCard
            current={{ id: 'lawn_landscape', label: INDUSTRY_PROFILES.lawn_landscape.label, description: INDUSTRY_PROFILES.lawn_landscape.description }}
          />
        </div>
      )
    case 'sales-tax':
      return (
        <div className="mx-auto max-w-2xl p-4">
          <SalesTaxCard
            initial={{
              enabled: true,
              rates: [
                { id: 'state', name: 'State', percent: 6, active: true },
                { id: 'county', name: 'Leon County surtax', percent: 1.5, active: true },
              ],
              defaultRateIds: ['state', 'county'],
            }}
          />
        </div>
      )
    case 'price-list':
      return (
        <div className="mx-auto max-w-2xl p-4">
          <PriceListCard
            customerId="00000000-0000-0000-0000-000000000001"
            lists={[
              { id: '00000000-0000-0000-0000-0000000000a1', name: 'Homeowner', is_default: true },
              { id: '00000000-0000-0000-0000-0000000000a2', name: 'Builder', is_default: false },
            ]}
            initialListId="00000000-0000-0000-0000-0000000000a2"
          />
        </div>
      )
    case 'tax-exemption':
      return (
        <div className="mx-auto max-w-2xl p-4">
          <TaxExemptionCard
            customerId="00000000-0000-0000-0000-000000000001"
            initial={{ exempt: true, reason: 'Church', certificateNumber: 'FL-85-123', documentId: null }}
            documents={[{ id: '00000000-0000-0000-0000-000000000002', label: 'Exemption certificate.pdf' }]}
          />
        </div>
      )
    case 'invoice-paper': {
      // ?s= a sample of e2e/invoice-fixtures.ts, or `master`.
      const sample = INVOICES[searchParams?.s ?? 'open']
      const face = FACES[sample?.f ?? 'lawn']
      return <InvoicePaper view={sample ? invoicePaper(sample.doc) : batchPaper(MASTER, '2026-12-15')} logoHref={face.logoHref} color={face.color} tools={<><BackLink href="/billing" label="Money" className="mb-0" /><InvoicePrintButton /></>} />
    }
    case 'draw-request':
      return <DrawRequestView draw={harnessDraw(searchParams?.big === '1')} jobId="job-0037" today="2026-12-28" company={{ name: 'Summit Homes', address: '100 Main Street, Concord NC 28025', phone: '(704) 555-0100', email: 'office@summit.test', read: true }} />
    case 'job-tabs':
      return <>{harnessLook(searchParams)}<JobTabsSample q={searchParams ?? {}} /></>
    case 'job-page':
      return (
        <JobDetailClient
          initialJob={HARNESS_JOB as never}
          paymentMethod="finance"
          userRole="admin"
          canViewReportFinancials
          canViewProfitability
          canDeleteProductionJob={false}
          canViewJobBilling
          canEditPayrollAttribution
          canEditFinancialSource={false}
          isSuperAdmin
          financialSourceProposalOptions={[]}
          changeOrdersSection={null}
        />
      )
    case 'job-page-lawn':
      // Lawn company crawl (e2e LAWN_CRAWL): the one job page with lawn data and the lawn profile.
      return (
        <JobDetailClient
          initialJob={HARNESS_JOB_LAWN as never}
          orgProfile={clientOrgProfile(resolveOrgProfile({ profile: { id: 'lawn_landscape' } }))}
          orgFeatures={resolveOrgProfile({ profile: { id: 'lawn_landscape' } }).features}
          jobTypeLabel="Lawn care"
          paymentMethod="cash"
          userRole="admin"
          canViewReportFinancials
          canViewProfitability
          canDeleteProductionJob={false}
          canCancelJob
          canViewJobBilling
          canEditPayrollAttribution
          canEditFinancialSource={false}
          isSuperAdmin
          financialSourceProposalOptions={[]}
          changeOrdersSection={null}
        />
      )
    case 'job-v2-ops':
    case 'job-v2-owner': {
      const owner = params.screen === 'job-v2-owner'
      return (
        <JobDetailClient
          initialJob={HARNESS_JOB_0037 as never}
          paymentMethod="finance"
          userRole={owner ? 'admin' : 'operations'}
          canViewReportFinancials={owner}
          canViewProfitability
          canEditJobs
          canDeleteProductionJob={false}
          canCancelJob={owner}
          canViewJobBilling
          canEditPayrollAttribution={owner}
          canEditFinancialSource={false}
          isSuperAdmin={owner}
          financialSourceProposalOptions={[]}
          changeOrdersSection={null}
        />
      )
    }
    case 'announcement-banner':
      return (
        <div>
          <div className="bg-gray-800 p-4 text-white">Site header</div>
          <AnnouncementBanner />
          <div className="p-4"><button type="button" className="min-h-[44px] rounded-lg bg-brand-800 px-4 text-white">Page main action</button></div>
        </div>
      )
    case 'announcements-admin':
      return <AnnouncementsClient />
    case 'reports-home':
      return <ReportsPage />
    case 'reports-explore':
      // As app/reports/explore/page.tsx renders it: ?nav=1 puts the real menu beside it.
      return searchParams?.nav === '1' ? <><Nav /><ExploreClient /></> : <ExploreClient />
    case 'reports-labor':
      return <LaborReportClient defaultFrom="2026-09-29" defaultTo="2026-12-28" />
    case 'reports-coaching':
      return <CoachingClient currentUserId="u1" currentUserName="Jordan Reyes" currentUserRole="admin" isManager canReports canExport tabs={<ReportsTabs active="coaching" overview forecast coaching />} />
    case 'reports-coaching-crews':
      return <CoachingClient currentUserId="u1" currentUserName="Jordan Reyes" currentUserRole="admin" isManager canReports canExport crews initialView="crews" tabs={<ReportsTabs active="coaching" overview forecast coaching />} />
    case 'job-sheets':
      return <JobSheetsEditor initialSheet={HARNESS_RUN_SHEET as never} canEdit scope={null} coverage={{} as never} showOrder={false} />
    case 'bonuses':
      if (searchParams?.nav === '1') return <>{harnessLook(searchParams)}<PageShell width="detail"><BonusApprovalClient isFullAdmin windows={HARNESS_WEEK} /></PageShell></>
      return <div className="min-h-screen bg-surface-subtle"><main className="mx-auto max-w-3xl px-4 py-4"><BonusApprovalClient isFullAdmin windows={HARNESS_WEEK} /></main></div>
    case 'dashboard':
      return <DashboardClient profile={HARNESS_DASHBOARD.profile} stats={HARNESS_DASHBOARD.stats} progress={HARNESS_DASHBOARD.progress} pendingPrompts={[]} settings={{}} />
    case 'dashboard-cards':
      return <div className="min-h-screen bg-gray-50"><CardDashboard firstName="Pat" cards={HARNESS_CARD_DASHBOARD} canEdit /></div>
    case 'dashboard-office':
      return <div className="min-h-screen bg-gray-50"><CardDashboard firstName="Pat" cards={HARNESS_OFFICE_DASHBOARD} canEdit={false} /></div>
    case 'dashboard-my-day':
      return <div className="min-h-screen bg-gray-50"><CardDashboard firstName="Tony" cards={HARNESS_MY_DAY} canEdit={false} /></div>
    case 'today-owner':
      return harnessToday('owner')
    case 'today-busy':
      return harnessToday('owner', { busy: true })
    case 'today-office':
      return harnessToday('office')
    case 'today-sales':
      return harnessToday('sales')
    case 'today-field':
      return harnessToday('field')
    case 'today-service-owner':
      return harnessToday('service-owner')
    case 'today-empty':
      return harnessToday('service-owner', { empty: true })
    case 'today-clear':
      return harnessToday('owner', { clear: true })
    case 'today-crew':
      return harnessToday('crew')
    case 'dashboard-home-empty':
      return <div className="min-h-screen bg-gray-50"><RoleDashboard firstName="Evan" role="owner" showFilters divisions={HARNESS_DIVISIONS} cards={[...HARNESS_EMPTY_ROLE, { ...HARNESS_CHART_PROGRESS, total: 0, segments: [], center: { value: 0, text: 'open jobs' }, finished: undefined }, { ...HARNESS_CHART_DIVISIONS, total: 0, segments: [] }]} layout={[...HARNESS_EMPTY_ROLE.map((c) => c.key), 'production-progress', 'work-distribution']} offered={[]} custom={false} userId="harness-user" scoreboard={{ role: 'admin', orgProfile: clientOrgProfile(resolveOrgProfile({ profile: { id: 'lawn_landscape' } })), canvassing: false }} /></div>
    case 'team-page':
      return <div className="min-h-screen bg-surface-subtle"><Nav /><main className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-4 sm:px-6"><TeamDirectory directory={HARNESS_DIRECTORY} board={HARNESS_BOARD} /></main></div>
    case 'team-page-forty':
    case 'team-page-off': {
      const d = harnessTeamOf(params.screen === 'team-page-off' ? 2 : 40, params.screen === 'team-page-off')
      return <div className="min-h-screen bg-surface-subtle"><Nav /><main className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-4 sm:px-6"><TeamDirectory directory={d.directory} board={d.board} /></main></div>
    }
    case 'team-page-field':
      return <div className="min-h-screen bg-surface-subtle"><Nav /><main className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-4 sm:px-6"><TeamDirectory directory={HARNESS_FIELD_DIRECTORY} board={HARNESS_FIELD_BOARD} /></main></div>
    case 'team-page-setter':
      return <div className="min-h-screen bg-surface-subtle"><Nav /><main className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-4 sm:px-6"><TeamDirectory directory={HARNESS_SETTER_DIRECTORY} board={HARNESS_FIELD_BOARD} /></main></div>
    case 'dashboard-empty':
      return <div className="min-h-screen bg-gray-50"><CardDashboard firstName="Pat" cards={HARNESS_EMPTY_DASHBOARD} canEdit emptyStart /></div>
    case 'dashboard-role-owner':
    case 'dashboard-role-ops':
    case 'dashboard-role-sales': {
      // The three standard presets (lib/dashboard-roles.ts) as the server hands them over; the scoreboard card loads /api/dashboard/team-stats.
      const role = params.screen === 'dashboard-role-owner' ? 'owner' : params.screen === 'dashboard-role-ops' ? 'ops' : 'sales'
      const base = role === 'owner' ? HARNESS_ROLE_OWNER : role === 'ops' ? HARNESS_ROLE_OPS : HARNESS_ROLE_SALES
      // Financial performance, moved from Today (2026-12-23): after the charts for the owner.
      const perf = { kind: 'performance' as const, key: 'financial-performance', label: 'Financial performance', setTargetHref: '/admin/goals', initial: buildPerfView({ period: 'month', metric: 'sold', today: '2026-12-23', span: { start: '2026-12-01', end: '2026-12-31' }, daily: new Map([['2026-12-02', 18400], ['2026-12-08', 26100], ['2026-12-15', 31900], ['2026-12-21', 36160]]), goals: new Map([['2026-12', 190000]]) }) }
      const more = ([['revenue-month', 'Billed this month', 'money', 98250], ['projects-active', 'Jobs in progress', 'count', 4], ['appointments-week', 'Appointments', 'count', 11], ['sits-week', 'Sits this week', 'count', 0], ['inspections-set-week', 'Inspections set', 'count', 0]] as const).map(([key, label, display, value]) => ({ kind: 'tile' as const, key, label, display, value, goal: null }))
      const f = role === 'owner' ? { ...base, cards: [...base.cards.slice(0, 6), perf, ...more, ...base.cards.slice(6)], layout: [...base.layout.slice(0, 6), 'financial-performance', ...base.layout.slice(6)] } : base
      // The cockpit's filters come from the URL like the real page (?division=, ?dates=, ?focus=1); the numbers are the fixture's.
      const hf = parseDashboardFilters(searchParams ?? {}, HARNESS_DIVISIONS.map((d) => d.slug))
      // ?overview=1: the ops preset with the operations screen under it, as ops staff get it.
      const overview = role === 'ops' && !!searchParams?.overview
      // Notes and names under a filter, by the page's own rules (the numbers stay the fixture's).
      const seen = (c: TodayCardData): TodayCardData => {
        const def = dashboardCardByKey(c.key)
        if (!def || (!hf.division && !hf.dates)) return c
        const n = filterNoteFor(def, { division: !!hf.division, dates: !!hf.dates })
        return { ...c, ...(hf.dates && cardFilterSupport(def).dates ? { label: periodFreeLabel(c.label) } : {}), ...(n ? { filterNote: n } : {}) } as TodayCardData
      }
      const shownCards: TodayCardData[] = [...f.cards, ...(overview ? [{ kind: 'widget' as const, key: 'ops-overview', label: 'Operations overview', widget: 'ops-dashboard' as const }] : [])].map(seen)
      return <div className="min-h-screen bg-gray-50"><RoleDashboard firstName="Pat" role={role} cards={shownCards} ops={overview ? { profile: {} as never, canJobBoard: true } : undefined} layout={f.layout} offered={f.offered} custom={role === 'sales'} userId="harness-user" scoreboard={{ role: role === 'owner' ? 'admin' : role === 'ops' ? 'operations' : 'sales_rep', orgProfile: clientOrgProfile(resolveOrgProfile({ profile: { id: 'roofing' } })), canvassing: true }}
        filters={hf} divisions={HARNESS_DIVISIONS} spanLabel={filterSpan(hf, '2026-12-23')?.label ?? null} showFilters={role !== 'sales'} shortcuts={HARNESS_SHORTCUTS} /></div>
    }
    case 'dashboard-cards-editor':
      return <div className="mx-auto max-w-4xl px-4 py-4"><DashboardCardsEditor /></div>
    case 'whats-new': {
      // The real view with the real list, filtered for an owner (or ?who=setter); ?show= / ?older= work as on the page.
      const setter = searchParams?.who === 'setter'
      const viewer: UpdatesViewer = {
        pages: new Set(setter ? ['/today', '/canvass', '/team'] : ['/today', '/canvass', '/team', '/ops/schedule', '/customers', '/my-pay', '/reports']),
        fieldRole: setter, crewOnly: false, canvassToday: false, opensToday: !setter, leadsCrew: !setter, canEditJobs: !setter, customerRecords: !setter, newQuote: !setter,
        reports: new Set(setter ? [] : ['profit-by-builder']), canExport: !setter,
      }
      return (
        <>
          {harnessLook(searchParams)}
          <PageShell>
            <WhatsNewView base="/dev-harness/whats-new" fromSignIn={searchParams?.from === 'signin'} updates={updatesFor(viewer)} tab={updateTabFrom(searchParams?.show)} older={searchParams?.older === '1'}
              announcement={{ title: 'Holiday hours for the week', lines: ['The office closes early on Thursday. Put your notes in before you leave.'] }} />
          </PageShell>
        </>
      )
    }
    case 'nav':
      return (
        <div className="min-h-screen bg-surface-subtle">
          <Nav />
          <main className="p-4"><h1 className="text-ui-xl font-bold text-ink">Page content</h1></main>
        </div>
      )
    case 'ai-change':
      return (
        <main className="mx-auto max-w-xl px-4 py-6 text-ink">
          <AiChangeReview id="c1" appName="Claude" personName="Dana Whitfield" ttlMinutes={30} title="Add a note to Smith, John" lines={[{ label: 'Customer', value: 'Smith, John · 12 Oak Street' }, { label: 'Note', value: 'Called back. Wants the inspection moved to Thursday afternoon after 3 pm.' }]} links={[{ label: 'Open customer', path: '/customers/1' }]} warnings={[]} status="pending" result={null} writesOn />
        </main>
      )
    // The redesigned review page with a price book change (Evan's case) and the batch list; ?look=precision|pearl_sage|arx_charcoal, none = plain.
    case 'ai-change-price': {
      const look = searchParams?.look
      return (
        <main className="min-h-screen bg-surface-subtle">
          {look === 'precision' || look === 'pearl_sage' || look === 'arx_charcoal' ? <HarnessLook preset={look} /> : null}
          <div className="mx-auto max-w-3xl px-4 py-4">
            <AiChangeReview id="c1" appName="Claude" personName="Evan Waltz" ttlMinutes={30} title="Add a price book item" summary={'Add "Slab grade" — $400.00 per lot to Default Pricebook'} lines={HARNESS_AI_PRICE_LINES} links={[{ label: 'Open the price book', path: '/admin/pricing?tab=price-book' }]} warnings={[]} status="pending" result={null} writesOn expiresAt={new Date(Date.now() + 23 * 60_000).toISOString()} expiresLabel="12:44 PM" othersWaiting={14} />
          </div>
        </main>
      )
    }
    case 'ai-changes-batch': {
      const look = searchParams?.look
      return (
        <main className="min-h-screen bg-surface-subtle">
          {look === 'precision' || look === 'pearl_sage' || look === 'arx_charcoal' ? <HarnessLook preset={look} /> : null}
          <div className="mx-auto max-w-3xl px-4 py-4">
            <AiChangesBatch writesOn items={HARNESS_AI_BATCH} />
          </div>
        </main>
      )
    }
    case 'connect-ai':
      return <div className="mx-auto max-w-3xl p-4"><ConnectAiCard address="https://crm.example.com/mcp" companyName="Example Roofing" /></div>
    case 'settings-hub':
      return <div className="mx-auto max-w-6xl p-4"><h1 className="text-ui-xl font-bold text-ink">Settings</h1><SettingsHub groups={visibleSettingsGroups({ canCost: true, canPayroll: true, canSuperuser: true, canWorkAreas: true })} /></div>
    case 'today':
      return (
        <div className="mx-auto flex max-w-5xl flex-col gap-4 p-4">
          <h1 className="text-ui-xl font-bold text-ink">Today</h1>
          <StatTiles tiles={[{ label: 'Sits this week', value: 4, compare: { current: 4, previous: 3, vs: 'vs last week' } }, { label: 'Sales this week', value: 2, compare: { current: 2, previous: 2, vs: 'vs last week' } }]} />
          <NeedsYouStrip list={buildNeedsYouList({ queues: HARNESS_QUEUES, health: null, strip: [], caps: { edit: true, billing: true } })} />
        </div>
      )
    case 'page-shell':
      return (
        <PageShell nav={false} width="detail" bottomBar={<><Button className="flex-1">Mark done</Button><Button variant="secondary">Notes 3</Button></>}>
          <PageHeader title="Testing Tester" />
          {Array.from({ length: 24 }, (_, i) => <p key={i} className="rounded-ui border border-surface-line bg-surface p-3 text-ui-base">Row {i + 1}</p>)}
          <p data-testid="last-row" className="rounded-ui border border-surface-line bg-surface p-3 text-ui-base">Last row</p>
        </PageShell>
      )
    case 'page-shell-nav':
      return (
        <PageShell nav inlineAt="lg" width="detail" bottomBar={<><Button className="flex-1">Mark done</Button><Button variant="secondary">Notes 3</Button></>}>
          <PageHeader title="Testing Tester" />
          {Array.from({ length: 24 }, (_, i) => <p key={i} className="rounded-ui border border-surface-line bg-surface p-3 text-ui-base">Row {i + 1}</p>)}
          <p data-testid="last-row" className="rounded-ui border border-surface-line bg-surface p-3 text-ui-base">Last row</p>
        </PageShell>
      )
    case 'page-header':
      return (
        <PageShell nav={false} width="detail">
          <PageHeader
            back={{ href: '/customers', label: 'Customers' }}
            title="Bartholomew Featherstonehaugh-Montgomery and Associates Roofing Holdings"
            subtitle="12 Oak Lane, Concord"
            meta="Last contact Dec 1 · call"
            actions={<><Button variant="secondary">Call</Button><Button variant="secondary">Text</Button><Button variant="secondary">Email</Button></>}
            more={<Button variant="secondary">More</Button>}
            primary={<Button>Mark done</Button>}
          />
        </PageShell>
      )
    case 'stat-tiles':
      return (
        <PageShell nav={false} width="detail">
          <StatTiles tiles={[{ label: 'Billed this week', value: '$1,234,567.89', href: '/billing', compare: { current: 1234567, previous: 1102000, vs: 'vs last week' } }, { label: 'Unpaid', value: '$98,765.43', tone: 'warn', hint: '12 invoices', compare: { current: 12, previous: 9, vs: 'vs last week', lowerIsBetter: true } }, { label: 'Overdue', value: null }, { label: 'Next visit', value: 'Not scheduled', trend: { dir: 'up', text: '3 this week' } }, { label: 'Quote', value: '3 · 1 accepted, 1 open, 1 declined' }]} />
        </PageShell>
      )
    case 'lead-header':
      // The lead page's header actions (app/leads/[id]/LeadView.tsx): More must stay on a phone screen.
      return (
        <div className="min-h-screen bg-surface-subtle">
          <RecordHeader
            back={{ href: '/leads', label: 'Leads' }}
            name="Ashley Gaines"
            address="12 Oak Ridge Rd, Charlotte, NC"
            actions={<div className="flex flex-wrap items-center gap-2"><ContactActions dealId={null} phone="(704) 555-0100" email="ashley@example.com" surface="sales" showLog={false} /><LeadMore leadId="l1" hasOpportunity={false} canDelete /></div>}
          >
            <div className="flex flex-col gap-2 border-t border-surface-line pt-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-ui-base font-semibold text-ink">No inspection booked yet.</p>
              <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:items-center"><Button>Schedule inspection</Button><NewQuoteButton leadId="l1" word="Proposal" customerName="Ashley Gaines" customerAddress="12 Oak Ridge Rd" hasPlace /></div>
            </div>
          </RecordHeader>
        </div>
      )
    case 'customer-file':
      return <FileSample kind="job" />
    case 'customer-file-new':
      return <FileSample kind="new" />
    case 'customer-file-many':
      return <FileSample kind="many" />
    case 'customer-file-cancelled':
      return <FileSample kind="cancelled" />
    case 'customer-file-nomoney':
      return <FileSample kind="nomoney" />
    case 'customer-file-service':
      return <FileSample kind="service" />
    case 'customer-file-with-lots':
      return <FileSample kind="builder" />
    case 'customer-file-lawn-job':
      return <FileSample kind="lawn" />
    case 'customer-file-builder-measure': {
      // A builder with 13 lots on the no-deal page (no file header): one Add lots in the card header, one Measure per lot, no list of 13 yard links.
      const lotsTools = { developments: ['Oak Ridge'], trades: [], canCreateJobs: false, agreements: {}, canSendAgreement: true, canOpenBoard: true }
      const rows = Array.from({ length: 13 }, (_, i) => ({ ...(HARNESS_PROPERTIES[0] as Property), id: `lot-${i + 1}`, label: null, community: 'Oak Ridge', lot: String(i + 1), address_text: `${100 + i * 4} Oak Ridge Dr, Concord, NC`, address_line1: `${100 + i * 4} Oak Ridge Dr`, notes: null, access_notes: null })) as Property[]
      return (
        <main className="mx-auto max-w-3xl space-y-4 p-4">
          <PropertiesCard customerId="cust-3" initial={rows} ready canEdit accessNotes propertyFields={[]} builder builderChip="Builder" canMeasure lots={lotsTools} />
        </main>
      )
    }
    case 'customer-file-builder':
    case 'customer-file-builder-phone': {
      // A builder (new-build category) whose deal has no pipeline yet: Add lots leads the header and the Developments card heads the Overview.
      // The -phone screen has one development that needs an agreement and notes on: the bar holds Notes + Add lots + Send agreement.
      const phone = params.screen === 'customer-file-builder-phone'
      const lotsTools = { developments: ['Oak Ridge'], trades: [], canCreateJobs: false, agreements: {}, canSendAgreement: true, canOpenBoard: true }
      return (
        <div className="min-h-screen bg-surface-subtle">
          <FileHeader ctx={{ ...HARNESS_FILE_CTX_LAWN, viewer: { pricingBarred: false, setterLike: false }, proposalWord: 'Quote', category: 'new_build', job: null, proposalCount: 0, signedContract: false, next: null } as never} canSendForSignature canEditCustomer builder={{ customerId: 'cust-3', lots: lotsTools, lotCount: phone ? 3 : 0, developmentCount: phone ? 1 : 0, progressLine: phone ? '3 lots in 1 development' : 'Add this builder’s lots to get started.' }} />
          <main className="mx-auto max-w-7xl space-y-4 p-4">
            <PropertiesCard customerId="cust-3" initial={phone ? ([1, 2, 3].map((n) => ({ ...(HARNESS_PROPERTIES[0] as Property), id: `lot-${n}`, label: null, community: 'Oak Ridge', lot: String(n), address_text: `Lot ${n}, Oak Ridge`, address_line1: `Lot ${n}, Oak Ridge`, notes: null, access_notes: null })) as Property[]) : []} ready canEdit accessNotes propertyFields={[]} builder hideAddLots lots={lotsTools} />
          </main>
        </div>
      )
    }
    case 'customer-file-lawn':
      return (
        <div className="min-h-screen bg-surface-subtle">
          <FileHeader ctx={HARNESS_FILE_CTX_LAWN as never} canSendForSignature canEditCustomer />
          <main className="mx-auto max-w-7xl p-4"><ThreadPanel customerId="c1" dealId="d2" variant="page" /></main>
        </div>
      )
    case 'waiting-for-signature':
      return (
        <div className="mx-auto flex max-w-5xl flex-col gap-4 bg-surface-subtle px-4 py-4">
          <WaitingForSignatureCard total={11} items={[{ id: 'r1', customer: 'Pat Lee', form: 'Photo release', sentOn: 'Dec 14', href: '/signing?open=r1' }, { id: 'r2', customer: 'Maple Ridge Builders with a long company name that must wrap cleanly', form: 'Development agreement: Maple Ridge Phase 2', sentOn: 'Dec 12', href: '/signing?open=r2' }]} />
        </div>
      )
    case 'signing-list-open':
      return <div className="px-3 py-4"><SigningList openId="sr3" /></div>
    case 'signing-list':
      return <div className="px-3 py-4"><SigningList /></div>
    case 'signing-list-in-order':
      return <div className="px-3 py-4"><SigningList openId="sr4" /></div>
    case 'send-document-in-order':
      return <div className="px-3 py-4"><SendDocumentFlow prefill={{ templateId: 't2' }} me={{ name: 'Nathan Hall', email: 'nathan@example.com' }} /></div>
    case 'work-orders':
      return <WorkOrdersClient initialWorkOrders={HARNESS_WORK_ORDERS as never} windows={HARNESS_WEEK} />
    case 'customers': {
      // The page as app/customers draws it. ?n= that many made-up people (0 = none), ?look=pearl = the Pearl & Sage look.
      const people = searchParams?.n === undefined ? HARNESS_CUSTOMERS.map((c, i) => ({ ...c, owes_cents: i < 3 ? 120000 : undefined })) : harnessPeople(Number(searchParams.n))
      return <PageShell width="list">{harnessLook(searchParams)}<CustomersPageClient customers={people} query="" canStart listFailed={searchParams?.fail === '1'} tiles={customerTiles(people, { recurringOn: false, monthStartIso: '2026-10-01T00:00:00Z', owing: people.filter((c) => c.owes_cents).length })} /></PageShell>
    }
    case 'customers-empty-lawn':
      return <div className="mx-auto max-w-7xl p-4"><CustomersPageClient customers={[]} query="" customerFile showLinkTools={false} /></div>
    case 'customers-recurring':
      return <div className="mx-auto max-w-7xl p-4"><CustomersPageClient customers={HARNESS_CUSTOMERS.map((c) => ({ ...c, recurring: c.id === 'c1' }))} query="" showRecurring tiles={customerTiles(HARNESS_CUSTOMERS.map((c) => ({ ...c, bought: true, recurring: c.id === 'c1' })), { recurringOn: true, monthStartIso: '2026-10-01T00:00:00Z', owing: null })} /></div>
    case 'proposals':
      return <>{harnessLook(searchParams)}<ProposalsPage /></>
    case 'proposal-builder':
      return <ProposalBuilderPage />
    case 'leads':
      return <>{harnessLook(searchParams)}<PipelineFrame active="leads" tabs={{ leads: true, deals: true }}><LeadsClient profile={{ id: 'u1', org_id: 'org-1', role: 'admin' }} canViewInbound campaigns={[{ id: 'cm1', name: 'Fall storm' }]} leadSources={[{ id: 'ls1', name: 'Website' }]} users={[{ id: 'u1', full_name: 'Jordan Setter' }]} /></PipelineFrame></>
    case 'job-profit': {
      const month = { monthStart: '2026-10-01', today: '2026-10-15', prevStart: '2026-09-01', prevEnd: '2026-09-15' }
      if (searchParams?.many !== '1') return <div className="p-4"><JobProfitTable rows={HARNESS_PROFIT_ROWS} month={month} /></div>
      // The page as an owner sees it: the app menu, the title and 45 jobs.
      return (
        <div className="min-h-screen bg-gray-50">
          <Nav />
          <main className="mx-auto max-w-[1600px] px-4 py-4 sm:px-6 sm:py-8 lg:px-8">
            <JobProfitTable rows={HARNESS_PROFIT_MANY} month={month} canApprove canExport company="Harness Co" />
          </main>
        </div>
      )
    }
    case 'opportunities':
      return <>{harnessLook(searchParams)}<PipelineFrame active="deals" tabs={{ leads: true, deals: true }}><DealsView /></PipelineFrame></>
    case 'appointments':
      return <>{harnessLook(searchParams)}<AppointmentsPage /></>
    case 'color-legend':
      return <ColorLegend />
    case 'ui-kit':
      return <UiKitHarness />
    case 'support-access':
      return <div className="mx-auto max-w-4xl p-3"><SupportAccessCard /></div>
    case 'support-banner':
      return (
        <div>
          <SupportBannerView company="Summit Lawn Care" user="Olive Owner" level="view" />
          <div className="p-4"><button type="button" className="min-h-[44px] rounded-lg bg-brand-800 px-4 text-white">Page main action</button></div>
        </div>
      )
    case 'default-plans':
      return <div className="p-3"><DefaultPlansCard /></div>
    case 'project-tools-money':
      return <div className="mx-auto max-w-xl p-3"><JobProjectTools part="money" features={{ projectTools: true, tradeBills: false }} jobId="job-1" canEdit isOwner /></div>
    case 'project-tools-crews':
      return <div className="mx-auto max-w-xl p-3"><JobProjectTools part="crews" features={{ projectTools: true, tradeBills: false }} jobId="job-1" canEdit isOwner={false} /></div>
    case 'selection-customer':
      return <SelectionClient token="abcdefghijklmnopqrstuvwx" view={HARNESS_PUBLIC_SELECTION as never} />
    case 'crew-daily-log':
      return <CrewPhotoCapture token="tok" tradeLabel="Framing" addressText="12 Elm Street, Concord NC 28025" jobNumber="26-0042" initialCounts={{ final_front: 1 }} brand={DEFAULT_DOCUMENT_BRAND} dailyLog />
    case 'my-pay':
      return searchParams?.nav === '1'
        ? <>{harnessLook(searchParams)}<PageShell width="detail" className="max-w-5xl"><MyPayClient /></PageShell></>
        : <div className="mx-auto max-w-xl p-4"><MyPayClient /></div>
    case 'admin-settings':
      return <GeneralSettingsHarness canEditBrand />
    case 'admin-settings-readonly':
      return <GeneralSettingsHarness canEditBrand={false} />
    case 'move-from-jobber':
    case 'move-from-jobber-done':
      return <div className="mx-auto max-w-3xl p-4"><h1 className="text-ui-xl font-bold text-ink">Move from Jobber</h1><MoveFromJobber /></div>
    case 'move-signed-docs':
      return <div className="mx-auto max-w-3xl p-4"><h1 className="text-ui-xl font-bold text-ink">Move signed documents</h1><MoveSignedDocuments /></div>
    case 'custom-fields-admin':
      return <div className="mx-auto max-w-3xl p-4"><h1 className="text-ui-xl font-bold text-ink">Custom fields</h1><CustomFieldsClient /></div>
    case 'customer-records': {
      const defs = HARNESS_CUSTOM_FIELDS.definitions as CustomFieldDefinition[]
      return (
        <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
          <h1 className="text-ui-xl font-bold text-ink">Gulf Coast Property Group</h1>
          <CustomFieldsCard entity="customer" recordId="cust-1" definitions={defs} initialValues={{ 'cf-gate': 'Dana (accounts payable)', 'cf-terms': 'Net 30' }} canEdit title="Customer details" />
          <PropertiesCard customerId="cust-1" initial={HARNESS_PROPERTIES as Property[]} ready canEdit accessNotes propertyFields={defs.filter((d) => d.entity === 'property')} />
          <CustomerDocumentsCard customerId="cust-1" initial={HARNESS_CUSTOMER_DOCUMENTS} canUpload properties={[{ id: 'prop-1', name: 'Main office · 2410 Crawfordville Hwy' }, { id: 'prop-2', name: 'Rental on Oak · 88 Oak Ridge Rd' }]} />
        </div>
      )
    }
    case 'service-plans':
      return (
        <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
          <h1 className="text-ui-xl font-bold text-ink">Gulf Coast Property Group</h1>
          <ServicePlansCard customerId="cust-1" />
        </div>
      )
    case 'visits-board':
      return <HarnessSchedule current="visits" visitsOn q={searchParams}><VisitsBoard /></HarnessSchedule>
    case 'all-work':
      return <HarnessSchedule current="all" visitsOn q={searchParams}><AllWorkCalendar /></HarnessSchedule>
    case 'remind':
      // The Remind sheet as the job page / Customer File header shows it (mocked /api/reminders, needs the `reminders` feature on).
      return (
        <div className="p-3">
          <RemindButton target={{ customerId: 'cust-1' }} />
        </div>
      )
    case 'ready-to-bill':
      return <ReadyToBill />
    case 'hours-to-bill':
      return <HoursToBill />
    case 'job-hourly':
      return <div className="mx-auto max-w-md p-4"><JobHourlyCard jobId="dddddddd-0000-4000-8000-000000000001" /></div>
    case 'new-lead':
      return (
        <div className="mx-auto max-w-3xl p-4">
          <LeadFormWithReferral
            orgId="o1"
            userId="p1"
            nameLabel="Customer / company name"
            serviceChoices={['Weekly lawn care', 'Pressure washing']}
            ownerChoices={[{ id: 'p1', name: 'Jordan Rivera' }, { id: 'p2', name: 'Sam Okafor-Whitfield' }]}
          />
        </div>
      )
    case 'lead-routing-settings':
      return (
        <div className="mx-auto max-w-3xl p-4">
          <LeadRoutingSettings
            initial={{
              routing: { mode: 'service', userIds: [], rules: [{ service: 'Weekly lawn care', userIds: ['p1'] }, { service: 'Pressure washing', userIds: ['p1', 'p2'] }], categoryRules: [] },
              reminder: { enabled: true, hours: 24 },
              leadOwnerId: null,
              people: [{ id: 'p1', name: 'Jordan Rivera' }, { id: 'p2', name: 'Sam Okafor-Whitfield' }],
              sources: [{ id: 's1', name: 'Website Contact Form', routing: null, autoAssignUserId: null, services: ['Weekly lawn care', 'Pressure washing'] }],
              services: ['Weekly lawn care', 'Pressure washing'],
              categories: [{ slug: 'residential', label: 'Residential' }, { slug: 'commercial', label: 'Commercial' }],
            }}
          />
        </div>
      )
    case 'customer-messages-settings':
      return <div className="mx-auto max-w-3xl p-4"><CustomerMessagesSettings initial={HARNESS_MESSAGES_VIEW} /></div>
    case 'texting-settings':
      return <div className="mx-auto max-w-3xl p-4"><TextingSettings /></div>
    case 'text-customer':
      return <TextCustomerDialog dealId="d1" open onClose={() => undefined} onSent={() => undefined} />
    case 'customer-messages-card':
      return (
        <div className="mx-auto max-w-2xl p-4">
          <CustomerMessagesCard
            customerId="c1"
            canEdit
            initial={{
              off: false,
              offAt: null,
              offBy: null,
              overrides: null,
              companyDays: { quote_follow_up: [3, 7], invoice_reminder: [0, 7, 14] },
              email: 'jane.smith.long.address@example.com',
              suppressed: null,
              recent: [
                { id: 'm1', kind: 'visit_reminder', status: 'sent', at: '2026-11-10T13:30:00Z', reason: null, subject: 'Reminder: we’ll see you tomorrow' },
                { id: 'm2', kind: 'invoice_reminder', status: 'skipped', at: '2026-11-09T13:30:00Z', reason: 'daily_limit', subject: null },
              ],
            }}
          />
        </div>
      )
    case 'crew-day-on-the-way':
      return <CrewDayList token="harness-token-harness-token-harness-4" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={HARNESS_CREW_DAY as CrewDayVisit[]} onTheWay />
    case 'crew-incentives-settings':
      return <div className="mx-auto max-w-md p-4"><CrewIncentivesSettingsCard /></div>
    case 'crew-scoreboard':
      return <div className="mx-auto max-w-md p-4"><CrewScoreboardCard data={HARNESS_CREW_SCOREBOARD as never} /></div>
    case 'company-logo':
      return <div className="mx-auto max-w-2xl p-4"><CompanyLogoCard initialLogoUrl="/dev-harness-logo.svg" initialDarkLogoUrl={null} confirmRemove={async () => true} /></div>
    case 'hourly-settings':
      return <div className="mx-auto max-w-md p-4"><HourlyBillingSettingsCard /></div>
    case 'money-header':
      return <div className="mx-auto max-w-[1600px] space-y-4 p-4"><div className="flex justify-between"><h1 className="text-ui-xl font-bold text-ink">Money</h1><NewInvoiceButton /></div><StatTiles tiles={moneyTiles({ unpaid: { owedCents: 1234500, count: 9, overdueCents: 250000, overdueCount: 2 }, unpaidCapped: false, readyToBill: 4, billed7dCents: 880000 })} /></div>
    case 'bill-finished-jobs':
      return <BillFinishedJobsSheet customerId="c1" onClose={() => undefined} onCreated={() => undefined} />
    case 'batch-detail':
      return <BatchDetailDialog batchId="b1" onClose={() => undefined} />
    case 'portal-batch':
      return <PortalShell company={harnessFace(HARNESS_PORTAL_COMPANY, searchParams?.look)} wide><PortalBatchBody doc={HARNESS_BATCH_DOC as never} payOnline /></PortalShell>
    case 'all-invoices': {
      // The whole Money page. ?view=all is the All invoices tab, ?show=overdue the Overdue tile.
      const view = searchParams?.view === 'all' ? 'all' : 'unpaid'
      return (
        <>{harnessLook(searchParams)}<BillingView view={view} overdue={searchParams?.show === 'overdue'} canNew servicePlans hoursOn={false} door={[]} tiles={moneyTiles({ unpaid: { owedCents: 1234500, count: 9, overdueCents: 250000, overdueCount: 2 }, unpaidCapped: false, readyToBill: 4, billed7dCents: 880000 })} /></>
      )
    }
    case 'customer-invoices':
      return <div className="mx-auto max-w-2xl p-4"><CustomerInvoicesCard customerId="c1" /></div>
    case 'portal-signin':
      return <PortalSignIn company={harnessFace(HARNESS_PORTAL_COMPANY, searchParams?.look)} />
    case 'portal-link-problem':
      return <PortalSignIn company={harnessFace(HARNESS_PORTAL_COMPANY, searchParams?.look)} problem="link" />
    case 'portal-open-problem':
      return <PortalSignIn company={harnessFace(HARNESS_PORTAL_COMPANY, searchParams?.look)} problem="open" />
    case 'portal-roofing':
      return <PortalHomeView company={harnessFace(HARNESS_PORTAL_COMPANY, searchParams?.look)} home={HARNESS_PORTAL_ROOFING_HOME} payOnline />
    case 'portal-logo':
      // Logo-only header (a 1x1 data-URL stand-in is too small to judge: a wide inline SVG wordmark).
      return <PortalHomeView company={harnessFace(HARNESS_PORTAL_COMPANY, searchParams?.look)} home={HARNESS_PORTAL_ROOFING_HOME} payOnline />
    case 'portal-upcoming-installs':
      return <PortalHomeView company={harnessFace(HARNESS_PORTAL_COMPANY, searchParams?.look)} home={HARNESS_PORTAL_INSTALLS_HOME} payOnline />
    case 'portal-home':
      return <PortalHomeView company={harnessFace(HARNESS_PORTAL_COMPANY, searchParams?.look)} home={HARNESS_PORTAL_HOME} payOnline />
    case 'pay-page':
      return <PayClient token="harness-pay-token-harness-pay-token-harness" view={{ ...HARNESS_PAY_VIEW, company: harnessFace(HARNESS_PAY_VIEW.company, searchParams?.look) }} returned={false} />
    case 'pay-page-paid':
      return <PayClient token="harness-pay-token-harness-pay-token-harness" view={{ ...HARNESS_PAY_VIEW, company: harnessFace(HARNESS_PAY_VIEW.company, searchParams?.look), state: 'paid' }} returned />
    case 'save-card-page':
      return <PayClient token="harness-pay-token-harness-pay-token-harness" view={{ ...HARNESS_PAY_VIEW, company: harnessFace(HARNESS_PAY_VIEW.company, searchParams?.look), kind: 'save_card', state: 'save_card', invoice: null, cardOnFile: 'Visa •••• 4242' }} returned={false} />
    case 'save-card-door-page':
      return <PayClient token="harness-pay-token-harness-pay-token-harness" view={{ ...HARNESS_PAY_VIEW, company: harnessFace(HARNESS_PAY_VIEW.company, searchParams?.look), kind: 'save_card', state: 'save_card', invoice: null, consentText: 'I authorize Precision Maintenance to charge this card once, $300 plus any sales tax when your soft wash is done (agreement P-26-0101). Nothing is charged today, and this card is not used for anything else.', door: { price: '$300 plus any sales tax', when: '$300 plus any sales tax when your soft wash is done', what: 'soft wash', day: '2027-01-05' } }} returned={false} />
    case 'quickbooks-settings':
      return <div className="mx-auto max-w-2xl p-4"><QuickBooksCard /></div>
    case 'quickbooks-mapping':
      return <div className="mx-auto max-w-2xl p-4"><QuickBooksMappingCard /></div>
    case 'quickbooks-backfill':
      return <div className="mx-auto max-w-2xl p-4"><QuickBooksBackfillCard /></div>
    case 'quickbooks-setup':
      return <div className="mx-auto max-w-2xl p-4"><QuickBooksSetup /></div>
    case 'quickbooks-activity':
      return <div className="mx-auto max-w-2xl p-4"><QuickBooksActivityCard /></div>
    case 'online-payments-settings':
      return <div className="mx-auto max-w-2xl p-4"><OnlinePaymentsCard /></div>
    case 'quote-page':
      return <QuoteClient token="harness-quote-token-harness-quote-token-ab" view={{ ...HARNESS_QUOTE_VIEW, company: harnessFace(HARNESS_QUOTE_VIEW.company, searchParams?.look) }} />
    case 'quote-page-recurring':
      return <QuoteClient token="harness-quote-token-harness-quote-token-ab" view={{ ...HARNESS_QUOTE_RECURRING_VIEW, company: harnessFace(HARNESS_QUOTE_RECURRING_VIEW.company, searchParams?.look) }} />
    case 'quote-page-recurring-only':
      return <QuoteClient token="harness-quote-token-harness-quote-token-ab" view={{ ...HARNESS_QUOTE_RECURRING_VIEW, company: harnessFace(HARNESS_QUOTE_RECURRING_VIEW.company, searchParams?.look), required: [], options: [], hasOneTime: false, lines: HARNESS_QUOTE_RECURRING_VIEW.lines.filter((l) => l.service_plan_template_id) }} />
    case 'quote-page-softwash':
      return <QuoteClient token="harness-quote-token-harness-quote-token-ab" view={{ ...HARNESS_SOFTWASH_VIEW, company: harnessFace(HARNESS_SOFTWASH_VIEW.company, searchParams?.look) }} />
    case 'quote-page-softwash-here':
      return <SoftWashHere look={searchParams?.look} />
    case 'quote-page-softwash-signed':
      return <QuoteClient token="harness-quote-token-harness-quote-token-ab" view={{ ...HARNESS_SOFTWASH_VIEW, company: harnessFace(HARNESS_SOFTWASH_VIEW.company, searchParams?.look), state: 'approved', approval: { typedName: 'Pat Doe', approvedAt: '2026-12-21T15:00:00.000Z', totalCents: 0, depositCents: 0, taxCents: 0, chosenNames: ['Soft wash'], depositState: 'none', canPayOnline: false, copyHref: null } }} />
    case 'quote-page-approved':
      return <QuoteClient token="harness-quote-token-harness-quote-token-ab" view={{ ...HARNESS_QUOTE_VIEW, company: harnessFace(HARNESS_QUOTE_VIEW.company, searchParams?.look), state: 'approved', approval: { typedName: 'Pat Doe', approvedAt: '2026-11-11T15:00:00.000Z', totalCents: 180000, depositCents: 45000, taxCents: 11800, chosenNames: ['Mulch refresh (6 yards)'], depositState: 'due', canPayOnline: true, copyHref: '/api/files/signed/contract/harness' } }} />
    case 'price-approval':
      return <div className="mx-auto max-w-2xl p-4"><PriceApprovalCard proposalId="harness-proposal" /></div>
    case 'price-lock-settings':
      return <div className="mx-auto max-w-2xl p-4"><QuotePriceLockCard /></div>
    case 'fast-start-sheet':
      return <FastStartSheet onDone={() => undefined} onClose={() => undefined} />
    case 'quote-margin-settings':
      return <div className="mx-auto max-w-2xl p-4"><QuoteMarginCard /></div>
    case 'quick-pricing':
      return (
        <div className="mx-auto max-w-5xl p-4 pb-40">
          <QuickPricing items={HARNESS_QP_ITEMS} lines={HARNESS_QP_LINES} categoryLabel={(c) => c} saleCents={37500} showCosts problems={[{ key: 'phone', label: 'Phone number is missing', onFix: () => undefined }]} onSetQty={() => undefined} onChooseSize={() => undefined} />
          <QuoteMarginPanel lines={HARNESS_QP_MARGIN_LINES} itemsById={new Map(HARNESS_QP_ITEMS.map((i) => [i.id, i]))} saleCents={144500} targetPercent={30} overheadCents={0} />
        </div>
      )
    case 'quote-send-card':
      return <div className="mx-auto max-w-2xl p-4"><QuoteLinkCard proposalId="harness-proposal" /></div>
    case 'proposal-snapshot-history':
      return <div className="mx-auto max-w-2xl p-4"><ProposalSnapshotHistory proposalId="harness-proposal" /></div>
    case 'proposal-content-settings':
      return <div className="mx-auto max-w-2xl p-4"><ProposalContentCard proposalWord="Proposal" /></div>
    case 'quote-settings':
      return <div className="mx-auto max-w-2xl p-4"><QuoteApprovalCard /></div>
    case 'invoice-online':
      return (
        <div className="mx-auto max-w-2xl p-4">
          <InvoiceOnlinePayments
            invoiceId="inv-1"
            owed
            online={{ featureOn: true, ready: true, attempts: [
              { id: 'a1', kind: 'autopay', status: 'failed', label: 'Automatic payment didn’t go through (Visa •••• 4242)', amountCents: 9500, refundedCents: 0, at: '2026-11-10T12:00:00Z', note: 'Your card has insufficient funds.' },
              { id: 'a2', kind: 'checkout', status: 'processing', label: 'Bank payment processing (bank •••• 6789)', amountCents: 9500, refundedCents: 0, at: '2026-11-11T12:00:00Z', note: null },
            ] }}
          />
        </div>
      )
    case 'fleet':
      return <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-4 sm:px-6"><EquipmentScreen initial={HARNESS_FLEET as unknown as EquipmentData} /></div>
    case 'crew-day-typical':
    case 'crew-day-typical-fleet':
    case 'crew-day-typical-ready': {
      // A typical day: 3 service visits + 3 lots, clocked in; with and without the Fleet "Before you roll" card.
      const fleet = params.screen === 'crew-day-typical' ? null : { ...HARNESS_CREW_FLEET, checkedAt: params.screen === 'crew-day-typical-ready' ? '2026-11-10T12:02:00Z' : null }
      return <CrewDayList runSheets={HARNESS_CREW_FLOW.runSheets} token="harness-token-harness-token-harness-f" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={HARNESS_CREW_DAY as CrewDayVisit[]} projects={HARNESS_CREW_FLOW_PROJECTS} pallets={HARNESS_CREW_FLOW.pallets} afterTags={HARNESS_CREW_FLOW.afterTags} clock={HARNESS_CLOCK_STATE_FLOW_IN as unknown as ClockState} palletsLoaded={{ ready: true, value: 30 }} fleet={fleet as CrewFleetView | null} />
    }
    case 'crew-day-gutters': {
      // The real crew page, with a gutter job among the day's stops.
      const sheets = Object.fromEntries(Object.entries(HARNESS_CREW_FLOW.runSheets).map(([id, sheet]) => [id, { ...sheet, gutters: HARNESS_GUTTERS }]))
      return <CrewDayList runSheets={sheets} token="harness-token-harness-token-harness-g" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={[]} projects={HARNESS_CREW_FLOW_PROJECTS} pallets={HARNESS_CREW_FLOW.pallets} afterTags={HARNESS_CREW_FLOW.afterTags} clock={HARNESS_CLOCK_STATE_FLOW_IN as unknown as ClockState} palletsLoaded={{ ready: true, value: 30 }} />
    }
    case 'crew-day':
      return <CrewDayList token="harness-token-harness-token-harness-1" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={HARNESS_CREW_DAY as CrewDayVisit[]} />
    case 'crew-day-note':
      return <CrewDayList token="harness-token-harness-token-harness-6" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={HARNESS_CREW_DAY as CrewDayVisit[]} officeNote={'Gate code changed to 9921.\nBring the long hose for the Oak Ridge stop.'} />
    case 'crew-day-empty':
      return <CrewDayList token="harness-token-harness-token-harness-e" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={[]} clock={HARNESS_CLOCK_STATE as unknown as ClockState} tomorrow="Tomorrow: 4 stops, first Lot 16 · Pafford" />
    case 'crew-day-done':
      return <CrewDayList token="harness-token-harness-token-harness-d" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={(HARNESS_CREW_DAY as CrewDayVisit[]).map((v) => ({ ...v, status: 'completed' }))} clock={HARNESS_CLOCK_STATE_DAY as unknown as ClockState} />
    case 'my-day-full':
      // /my-day for a lead of one crew: the app's menu above the same crew day.
      return <><Nav /><CrewDayList token="me.harness-crew" viewerId="u1" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={HARNESS_CREW_DAY as CrewDayVisit[]} clock={HARNESS_CLOCK_STATE_DAY as unknown as ClockState} /></>
    case 'my-day-picker':
      return <div className="min-h-screen bg-surface-subtle"><Nav /><main className="mx-auto max-w-md px-4 py-6"><CrewPicker crews={[{ id: 'a', name: 'Green Team' }, { id: 'b', name: 'Sod Crew B' }]} /></main></div>
    case 'crew-day-money':
      return <CrewDayList token="harness-token-harness-token-harness-5" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={HARNESS_CREW_DAY_MONEY as CrewDayVisit[]} />
    case 'crew-day-clock':
      return <CrewDayList token="harness-token-harness-token-harness-2" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={HARNESS_CREW_DAY as CrewDayVisit[]} clock={HARNESS_CLOCK_STATE as unknown as ClockState} />
    case 'crew-day-clocked-in':
      return <CrewDayList token="harness-token-harness-token-harness-3" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={HARNESS_CREW_DAY as CrewDayVisit[]} clock={HARNESS_CLOCK_STATE_IN as unknown as ClockState} />
    case 'visit-feedback':
      // The two visit feedback forms (ids from the query; APIs mocked by the caller).
      return <AppointmentFeedbackPage />
    case 'close-feedback':
      return <CloseFeedbackPage />
    case 'my-day-clock':
      // Today / My day: the day clock card on its own, as Today places it (mocked /api/time/clock).
      return <div className="mx-auto flex max-w-5xl flex-col gap-4 px-4 py-4"><MyDayClock /></div>
    case 'crew-day-shift':
      return <CrewDayList token="harness-token-harness-token-harness-4" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={HARNESS_CREW_DAY as CrewDayVisit[]} clock={HARNESS_CLOCK_STATE_DAY as unknown as ClockState} />
    case 'crew-day-lot-themed':
      return <CrewDayList runSheets={HARNESS_CREW_RUN_SHEETS} lookVars={lookStyle({ preset: 'precision' })} token="harness-token-harness-token-harness-7" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={[]} projects={HARNESS_CREW_DAY_PROJECTS} pallets={HARNESS_CREW_LOT.pallets} lotItems={HARNESS_CREW_LOT.lotItems} afterTags={HARNESS_CREW_LOT.afterTags} />
    case 'crew-day-lot':
      return <CrewDayList token="harness-token-harness-token-harness-7" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={[]} projects={HARNESS_CREW_DAY_PROJECTS} pallets={HARNESS_CREW_LOT.pallets} lotItems={HARNESS_CREW_LOT.lotItems} afterTags={HARNESS_CREW_LOT.afterTags} />
    case 'job-labor-flags':
      // Job page Labor card with the office-only crew checks (mocked /api/ops/jobs/[id]/labor).
      return <div className="mx-auto max-w-2xl p-4"><JobLaborCard jobId="j1" /></div>
    case 'after-photos-settings':
      return <div className="mx-auto max-w-2xl p-4"><AfterPhotosSettingsCard /></div>
    case 'crew-day-flow':
      return <CrewDayList runSheets={HARNESS_CREW_FLOW.runSheets} token="harness-token-harness-token-harness-8" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={[]} projects={HARNESS_CREW_FLOW_PROJECTS} pallets={HARNESS_CREW_FLOW.pallets} afterTags={HARNESS_CREW_FLOW.afterTags} lotItems={{ 'job-lot-1': HARNESS_CREW_LOT.lotItems['job-grade-1'] }} clock={HARNESS_CLOCK_STATE_FLOW as unknown as ClockState} rememberedCrew={['aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000002']} palletsLoaded={{ ready: true, value: 30 }} />
    case 'crew-day-load':
      return <CrewDayList runSheets={HARNESS_CREW_FLOW.runSheets} token="harness-token-harness-token-harness-l" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={[]} projects={HARNESS_CREW_FLOW_PROJECTS} pallets={HARNESS_CREW_FLOW.pallets} afterTags={HARNESS_CREW_FLOW.afterTags} lotItems={{ 'job-lot-1': HARNESS_CREW_LOT.lotItems['job-grade-1'] }} clock={HARNESS_CLOCK_STATE_FLOW as unknown as ClockState} rememberedCrew={['aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000002']} palletsLoaded={{ ready: true, value: null }} />
    case 'crew-day-offline':
      return <CrewDayList runSheets={HARNESS_CREW_FLOW.runSheets} token="harness-token-harness-token-harness-8" renderedAt="2026-11-10T11:58:00.000Z" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={[]} projects={HARNESS_CREW_FLOW_PROJECTS} pallets={HARNESS_CREW_FLOW.pallets} afterTags={HARNESS_CREW_FLOW.afterTags} lotItems={{ 'job-lot-1': HARNESS_CREW_LOT.lotItems['job-grade-1'] }} clock={HARNESS_CLOCK_STATE_FLOW as unknown as ClockState} rememberedCrew={['aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000002']} palletsLoaded={{ ready: true, value: 30 }} />
    case 'crew-day-flow-running':
      return <CrewDayList runSheets={HARNESS_CREW_FLOW.runSheets} token="harness-token-harness-token-harness-9" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={[]} projects={HARNESS_CREW_FLOW_PROJECTS} pallets={HARNESS_CREW_FLOW.pallets} afterTags={HARNESS_CREW_FLOW.afterTags} lotItems={{ 'job-lot-1': HARNESS_CREW_LOT.lotItems['job-grade-1'] }} clock={HARNESS_CLOCK_STATE_FLOW_IN as unknown as ClockState} palletsLoaded={{ ready: true, value: 30 }} />
    case 'crew-day-checklist':
      // Job checklist with super sign-off on a running lot stop (lib/job-checklist.ts); Finish job's Done stays locked until all are ticked.
      return <CrewDayList runSheets={HARNESS_CREW_FLOW.runSheets} token="harness-token-harness-token-harness-c" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={[]} projects={HARNESS_CREW_FLOW_PROJECTS} pallets={HARNESS_CREW_FLOW.pallets} afterTags={HARNESS_CREW_FLOW.afterTags} clock={HARNESS_CLOCK_STATE_FLOW_IN as unknown as ClockState} palletsLoaded={{ ready: true, value: 30 }} checklists={HARNESS_JOB_CHECKLISTS} />
    case 'crew-day-project':
      return <CrewDayList token="harness-token-harness-token-harness-6" crewName="Green Team" companyName="Precision Maintenance" today="2026-11-10" visits={HARNESS_CREW_DAY as CrewDayVisit[]} projects={HARNESS_CREW_DAY_PROJECTS} clock={HARNESS_CLOCK_STATE as unknown as ClockState} />
    case 'job-clock':
      return <div className="mx-auto max-w-md p-4"><JobClockCard jobId="dddddddd-0000-4000-8000-000000000001" jobLabel="job 26-0141" /></div>
    case 'time-week':
      return (
        <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
          <TimeWeekClient initial={HARNESS_TIME_WEEK as unknown as TimeWeek} />
          <TimeClockSettingsCard />
        </div>
      )
    case 'install-account':
      return <div className="mx-auto max-w-lg p-4"><InstallAccountCard /><CrewDayCard /><CompanyHolidaysCard /></div>
    case 'crew-time-setup':
      return <div className="mx-auto max-w-lg p-4"><CrewTimeSetup subId="s1" /></div>
    case 'plan-templates':
      return <div className="mx-auto max-w-2xl p-4"><ServicePlanTemplatesCard /></div>
    case 'customer-page-no-deal':
      // /c/<id> for a customer with no deal (most customers at a lawn company): the same contact card, with Call / Text / Email on it.
      return (
        <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
          <CustomerInfoCard customer={{ id: 'cust-1', name: 'Dana Whitfield', phone: '7045550101', email: 'dana@example.com', address_text: '412 Oak Ridge Rd, Concord, NC 28025' }} canEdit addProperty={<div className="flex flex-wrap items-center gap-x-3 gap-y-1"><PropertiesCard customerId="cust-1" initial={HARNESS_PROPERTIES as Property[]} ready canEdit accessNotes propertyFields={[]} headerOnly /><CreateAddOnOpportunityButton customerId="cust-1" customerName="Dana Whitfield" inline /></div>} actions={<ContactActions dealId={null} phone="7045550101" email="dana@example.com" surface="overview" />} />
          <p className="px-1 text-ui-base text-ink">No deals yet.</p>
          <PropertiesCard customerId="cust-1" initial={HARNESS_PROPERTIES as Property[]} ready canEdit accessNotes propertyFields={[]} headerAdd />
        </div>
      )
    case 'customer-account':
      // The Account card and Referrals card of the Customer File (company-wide viewer).
      return (
        <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
          <AccountCard
            customerId="c1"
            customerName="Ashley Gaines"
            leads={[{ id: 'l1', homeowner_name: 'Ashley Gaines', address_text: '9 Elm St, Concord, NC', status: 'new' }]}
            projects={[{ id: 'p1', project_type: 'roofing', address_text: '9 Elm St, Concord, NC' }]}
            activities={[{ id: 'a1', type: 'call', body: 'Left a voicemail about the estimate.', created_at: '2026-11-03T15:00:00Z', users: { full_name: 'Riley Ops' } }]}
          />
          <div id="referrals"><ReferralsSection customerId="c1" customerName="Ashley Gaines" orgId="org-1" canManage /></div>
        </div>
      )
    case 'customer-file-send-form':
      // The header with "Send a form" (More menu) on, as for someone who may send forms.
      return (
        <div className="min-h-screen bg-surface-subtle">
          <FileHeader ctx={HARNESS_FILE_CTX as never} canSendForSignature />
          {/* The real file leaves room under its fixed action bar (app/c/.../layout.tsx). */}
          <div className="mx-auto max-w-3xl p-4 pb-28 lg:pb-4"><QuickActionBox remindTarget={{ customerId: 'c1' }} canSendForm canNote /></div>
        </div>
      )
    case 'customer-page-with-deal':
      // /c/<id>/d/<deal>/overview: the deal header (actions live there) over the same contact card.
      return (
        <div className="min-h-screen bg-surface-subtle">
          <FileHeader phoneAdds={['add-property', 'new-deal']} ctx={HARNESS_FILE_CTX as never} canEditCustomer />
          <div className="mx-auto max-w-3xl px-4 pt-3"><PropertyCard properties={[]} add={<div className="flex flex-wrap items-center gap-x-3 gap-y-1"><PropertiesCard customerId="c1" initial={ONE_PROPERTY_C1} ready canEdit accessNotes propertyFields={[]} headerOnly phoneInMore /><CreateAddOnOpportunityButton customerId="c1" customerName="Ashley Gaines" inline phoneInMore /></div>} /></div>
          <main className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
            <PropertiesCard customerId="c1" initial={ONE_PROPERTY_C1} ready canEdit accessNotes propertyFields={[]} headerAdd />
            <CustomerInfoCard customer={{ id: 'c1', name: 'Ashley Gaines', phone: '7045550102', email: 'ashley@example.com', address_text: '9 Elm St, Concord, NC' }} canEdit={false} />
          </main>
        </div>
      )
    case 'customer-records-plain':
      // A one-home customer at a company that doesn't use properties: only the small add links.
      return (
        <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
          <h1 className="text-ui-xl font-bold text-ink">Pat Customer</h1>
          <CustomFieldsCard entity="customer" recordId="cust-2" definitions={[]} initialValues={{}} canEdit />
          <PropertiesCard customerId="cust-2" initial={ONE_PROPERTY_CUST2} ready canEdit accessNotes propertyFields={[]} />
          <CustomerDocumentsCard customerId="cust-2" initial={[]} canUpload properties={[]} />
        </div>
      )
    case 'dormer-controls':
      return (
        <div className="mx-auto max-w-sm space-y-3 bg-gray-800 p-3">
          <AddDormerButton pickerOpen={false} onOpen={() => {}} onPick={() => {}} />
          <AddDormerButton pickerOpen onOpen={() => {}} onPick={() => {}} />
          <DormerDraftBanner kind="gable" onAddFace={() => {}} onDone={() => {}} />
        </div>
      )
    case 'siding-walls':
      return (
        <ExteriorMeasureClient
          subject={{ job_number: '26-0141', address_text: '12 Harness Way, Concord, NC', customer: { name: 'Pat Lee' } }}
          apiBase="/api/ops/jobs/job-1/measure"
          photoApiBase="/api/ops/jobs/job-1/measure/photos"
          backHref="/dev-harness/yard-card"
          backLabel="Back to job"
          printHref="/dev-harness/yard-card"
          storyHeightFt={AREA_MEASURE_DEFAULTS.storyHeightFt}
        />
      )
    case 'area-measure':
      return (
        <AreaMeasureClient
          address="1 Harness Way, Crawfordville, FL"
          lat={30.176}
          lng={-84.375}
          refs={{ customerId: 'cust-1', propertyId: null, opportunityId: null, leadId: null }}
          forLabel="Pat Lee"
          canSave
          cannotSaveReason={null}
          settings={AREA_MEASURE_DEFAULTS}
          canEditSettings
          backHref="/dev-harness/yard-card"
          mapsApiKey="harness-key"
        />
      )
    case 'area-measure-saved':
      return (
        <AreaMeasureClient
          address="1 Harness Way, Crawfordville, FL"
          lat={30.176}
          lng={-84.375}
          refs={{ customerId: 'cust-1', propertyId: null, opportunityId: null, leadId: null }}
          forLabel="Pat Lee"
          canSave
          cannotSaveReason={null}
          settings={AREA_MEASURE_DEFAULTS}
          canEditSettings
          initialShapes={[
            {
              id: 'saved-lawn',
              type: 'lawn',
              name: 'Front yard',
              sqft: 2400,
              points: [
                { lat: 30.17595, lng: -84.37505 },
                { lat: 30.17595, lng: -84.37485 },
                { lat: 30.17612, lng: -84.37485 },
                { lat: 30.17612, lng: -84.37505 },
              ],
            },
          ]}
          backHref="/dev-harness/yard-card"
          mapsApiKey="harness-key"
        />
      )
    case 'area-measure-readonly':
      return (
        <AreaMeasureClient
          address={null}
          lat={null}
          lng={null}
          refs={{ customerId: null, propertyId: null, opportunityId: null, leadId: null }}
          forLabel={null}
          canSave={false}
          cannotSaveReason="Open this from a customer or lead to save it."
          settings={AREA_MEASURE_DEFAULTS}
          canEditSettings={false}
          backHref="/dev-harness/yard-card"
          mapsApiKey="harness-key"
        />
      )
    case 'gutter-measure':
    case 'gutter-measure-saved': {
      const run = (id: string, feet: number, downspouts: number, points: Array<{ lat: number; lng: number }>, note: string | null = null) => ({ id, type: 'gutter' as const, points, typed: points.length === 0, feet, downspouts, downspoutsSet: false, note })
      return (
        <GutterMeasureClient
          address="1 Harness Way, Crawfordville, FL"
          lat={30.176}
          lng={-84.375}
          refs={{ customerId: 'cust-1', propertyId: null, opportunityId: 'opp-1', leadId: null }}
          forLabel="Pat Lee"
          canQuote
          canSave
          cannotSaveReason={null}
          settings={{ priceItemId: 'gut', downspoutSpacingFt: 35 }}
          items={[{ id: 'gut', name: '6 inch seamless gutter', price: 12 }]}
          canEditSettings
          roofWords
          initial={params.screen === 'gutter-measure' ? null : { cornersSet: null, runs: [run('r1', 71, 3, [{ lat: 30.17585, lng: -84.3751 }, { lat: 30.17585, lng: -84.37492 }, { lat: 30.17592, lng: -84.37492 }], 'Back left corner'), run('r2', 24, 1, [])] }}
          backHref="/dev-harness/yard-card"
          mapsApiKey="harness-key"
        />
      )
    }
    case 'crew-gutters':
      return (
        <div className="crew-skin mx-auto max-w-xl bg-surface-subtle p-3">
          <CrewGutterBlock
            mapsApiKey="harness-key"
            gutters={HARNESS_GUTTERS}
          />
        </div>
      )
    case 'yard-card':
      return (
        <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
          <YardMeasureCard customerId="cust-1" opportunityId="opp-1" rows={HARNESS_YARD_ROWS as never} properties={[{ id: 'p1', name: 'Home' }, { id: 'p2', name: 'Rental on Oak' }]} canMeasure />
        </div>
      )
    case 'categories':
      return (
        <div className="mx-auto flex max-w-md flex-col gap-4 p-4">
          <h1 className="text-ui-xl font-bold text-ink">Dana Whitfield</h1>
          <CategoryField url="/api/customers/c1" value={null} />
          <div className="rounded-xl border bg-white p-4">
            <CategoryField url="/api/ops/jobs/j1/category" value={null} inheritFrom="residential" label="Category for this job" />
          </div>
        </div>
      )
    case 'job-setup':
      return <div className="mx-auto max-w-3xl p-4"><h1 className="text-ui-xl font-bold text-ink">Job setup</h1><JobSetupClient /></div>
    case 'dispatch':
      return <HarnessSchedule current="day" visitsOn q={searchParams}><DispatchDay initialDay="2026-11-10" today="2026-11-10" visitsOn canEdit canViewCosts={false} canViewBilling={false} /></HarnessSchedule>
    case 'dispatch-today': {
      // Like the real page: opens on today (the harness's own clock).
      const d = new Date()
      const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      return <HarnessSchedule current="day" visitsOn q={searchParams}><DispatchDay initialDay={today} today={today} visitsOn canEdit canViewCosts={false} canViewBilling={false} /></HarnessSchedule>
    }
    case 'pay-statement':
      return <PathParamsContext.Provider value={{ periodId: 'p1' }}><CommissionStatementPage /></PathParamsContext.Provider>
    case 'pay-week': // ?nav=1: the frame of app/admin/payroll/page.tsx (menu included), for width checks
      return searchParams?.nav === '1'
        ? <>{harnessLook(searchParams)}<PageShell width="detail"><SettingsBackLink /><PayWeekClient /></PageShell></>
        : <div className="mx-auto max-w-7xl p-4"><PayWeekClient /></div>
    case 'pay-year':
      return <PageShell width="detail"><PayYearClient /></PageShell>
    case 'queued-edits':
      return (
        <div className="h-screen bg-gray-100">
          <header className="flex items-center justify-between bg-indigo-600 px-4 py-3 text-white"><p className="text-lg font-bold">Canvass</p><SyncStatus pendingCount={12} isOnline={false} /></header>
          <QueuedEditsNotice
            refused={[{ id: 'a', where: '18204 Featherstonehaugh Plantation Boulevard', reason: 'This pin was deleted.' }]}
            kept={[{ id: 'b', by: { userId: 'u', orgId: 'o' }, where: '9 Birch Ln', fields: ['phone', 'canvass_disposition', 'address_text'] }]}
            onRemove={() => undefined}
            onDismiss={() => undefined}
          />
        </div>
      )
    case 'unsent-doors':
    case 'unsent-doors-reload':
      return (
        <div className="h-screen bg-gray-100">
          <UnsentDoorsNotice
            others={3}
            unclaimed={[{ created_at: '2026-12-24T20:10:00Z' }, { created_at: '2026-12-24T22:02:00Z' }]}
            login={{ name: 'Jordan Vale', email: 'jordan@example.test', company: 'Example Lawn & Landscape' }}
            signedInAsOther={params.screen === 'unsent-doors-reload'}
            onClaim={() => undefined}
          />
          <button type="button" onClick={() => void signOutOfThisPhone()} className="m-4 min-h-[48px] rounded-lg border border-gray-400 bg-white px-4 text-base text-gray-900">Sign Out</button>
        </div>
      )
    case 'moved-host-pending':
      return <div className="h-screen bg-gray-100"><MovedHostNotice target={HANDOFF_TARGET} deps={HANDOFF_PENDING} /></div>
    case 'moved-host-attention':
      return <div className="h-screen bg-gray-100"><MovedHostNotice target={HANDOFF_TARGET} deps={HANDOFF_ATTENTION} /></div>
    case 'moved-host-ready':
      return <div className="h-screen bg-gray-100"><MovedHostNotice target={HANDOFF_TARGET} deps={HANDOFF_DONE} /></div>
    default:
      return phoneScreen(params.screen) ?? notFound()
  }
}

function BoardDemo() {
  const [q, setQ] = useState<URLSearchParams | null>(null)
  useEffect(() => setQ(new URLSearchParams(window.location.search)), [])
  if (!q) return null
  const money = q.get('money') !== '0'
  const trades = [{ slug: 'roofing', label: 'Roofing' }, { slug: 'gutters', label: 'Gutters' }, { slug: 'siding', label: 'Siding' }, { slug: 'windows', label: 'Windows' }]
  // ?owners=gone = some jobs belong to a person who left and some to nobody (no company default either).
  const gone = q.get('owners') === 'gone'
  const demo = harnessBoardDemo(Number(q.get('n') ?? 22))
  const jobs = gone ? demo.map((j, i) => (i % 2 ? { ...j, owner_user_id: i % 4 === 1 ? 'u-gone' : null } : j)) : demo
  return (
    <AtOps>
      {q.get('look') === 'none' ? null : <HarnessLook preset="pearl_sage" />}
      <OpsClient initialJobs={jobs as never} orgId="org-1" canViewProfitability={money} canViewCompanyTotals={money} viewerId={HARNESS_VIEWER_ID} jobOwners={{ people: [{ id: HARNESS_VIEWER_ID, name: 'Dana Harness' }], defaultOwnerId: gone ? null : HARNESS_VIEWER_ID }} canEditJobs canEditCustomer timeZone={DEFAULT_TIMEZONE} tradeList={trades} quoteHref="/proposals/builder" homeState="NC" />
    </AtOps>
  )
}

/** Jobs → Schedule as the page draws it: the view tabs and Send schedule; `?nav=1` adds the app's menu and top bar. */
function HarnessSchedule({ current, visitsOn = false, canEdit = true, q, children }: { current: ScheduleView; visitsOn?: boolean; canEdit?: boolean; q?: Record<string, string | undefined>; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-surface-subtle">
      {harnessLook(q)}
      {q?.nav === '1' ? <Nav /> : null}
      <ScheduleShell tabs={scheduleTabs(visitsOn, 'Visits')} current={current} canEdit={canEdit}>{children}</ScheduleShell>
    </div>
  )
}

const harnessLook = (q?: Record<string, string | undefined>) => (q?.look === 'pearl' ? <HarnessLook preset="pearl_sage" /> : null)

/** Made-up customers for the list screen. */
function harnessPeople(n: number) {
  const names = ['Ashley Gaines', 'Bill Cox', 'Dana Whitfield', 'Harold Benson', 'Owen Marsh', 'Grace Okafor', 'Amy Zhou', 'Tomika Greene', 'Bill Stratton', 'The Hendersons of Maple Ridge and Harbor Point Townhome Association']
  return Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: n === 1 ? names[0] : names[i % names.length], phone: i % 4 === 3 ? null : `(704) 555-${String(100 + i).padStart(4, '0')}`, email: i % 3 === 2 ? null : `person${i}@example.com`, address_text: i % 7 === 6 ? null : `${100 + i * 7} Union Street South, Concord NC`, bought: i % 3 !== 2, owes_cents: i % 4 === 0 ? 184000 + i * 1000 : undefined, created_at: i % 5 === 0 ? '2026-10-12T00:00:00Z' : '2026-08-02T00:00:00Z' }))
}

/** A company look on <html> (as the root layout does for a signed-in company), so dialogs in portals get it too. Default: the Charcoal & Gold preset. */
/** ?needs= edge states of "Needs you" on the whole page: none | one | many | ops (the ops audience). */
function needsEdge(kind: string) {
  const full = HARNESS_NEEDS_YOU as unknown as React.ComponentProps<typeof NeedsYouList>['report']
  const bare = { ...full, payPlans: [], endedPlans: [], appointments: [], jobs: [] }
  const report = kind === 'none' ? { ...bare, count: 0 }
    : kind === 'one' ? { ...bare, count: 1, jobs: full.jobs.slice(0, 1) }
      : kind === 'many' ? { ...full, count: 30, jobs: Array.from({ length: 24 }, (_, i) => ({ ...full.jobs[i % full.jobs.length], jobId: `j${i}`, jobNumber: `26-${String(100 + i).padStart(4, '0')}`, addressText: i % 3 ? full.jobs[i % full.jobs.length].addressText : '12450 Northwest Brookshire Boulevard Extension Building C Suite 1400, Huntersville NC 28078' })), appointments: Array.from({ length: 14 }, (_, i) => ({ ...full.appointments[0], appointmentId: `a${i}` })) }
        : full
  return { needsYou: report, needsYouAudience: kind === 'ops' ? ('ops' as const) : ('owner' as const) }
}

function HarnessLook({ preset = 'arx_charcoal' }: { preset?: 'arx_charcoal' | 'precision' | 'pearl_sage' }) {
  useEffect(() => {
    const el = document.documentElement
    const vars = lookStyle({ preset })
    for (const [k, v] of Object.entries(vars)) el.style.setProperty(k, v)
    el.dataset.look = 'themed'
    // The root layout's rule (app/layout.tsx): a look with a light menu gets the soft shape.
    if (vars['--theme-nav-surface' as keyof typeof vars] === 'light') el.dataset.lookShape = 'soft'
    return () => {
      delete el.dataset.lookShape
      for (const k of Object.keys(vars)) el.style.removeProperty(k)
      delete el.dataset.look
      delete el.dataset.lookShape
    }
  }, [preset])
  return null
}

const HARNESS_AI_PRICE_LINES = [
  { label: 'Price list', value: 'Default Pricebook (default)' },
  { label: 'Name', value: 'Slab grade' },
  { label: 'Price', value: '$400.00 per lot' },
  { label: 'Category', value: 'Other' },
  { label: 'Sales tax by default', value: 'No' },
  { label: 'Shown to the customer', value: 'Yes' },
]
/** A company loading its price list: 23 items in one batch, plus one change that has its own page. */
const HARNESS_AI_BATCH: AiBatchItem[] = [
  ...['Slab grade', 'Pad (includes lot scrape)', 'Curb cut', 'Final grade', 'Rough grade', 'Driveway cut', 'Lot clearing', 'Silt fence', 'Sod install', 'Seed and straw', 'Mulch beds', 'Pine straw', 'Irrigation rough-in', 'Irrigation trim', 'Downspout drain', 'French drain', 'Retaining wall block', 'Tree removal', 'Stump grinding', 'Trash haul-off', 'Street sweep', 'Erosion mat', 'Punch-out visit'].map((name, i) => ({
    id: `b${i}`,
    title: 'Add a price book item',
    summary: `Add "${name}" — $${275 + i * 25}.00 per lot to Default Pricebook`,
    lines: [{ label: 'Price list', value: 'Default Pricebook (default)' }, { label: 'Name', value: name }, { label: 'Price', value: `$${275 + i * 25}.00 per lot` }, { label: 'Category', value: 'Other' }, ...(i === 1 ? [{ label: 'Description', value: 'Pad cut to plan height, compacted in lifts, lot scraped and debris hauled off' }] : []), { label: 'Sales tax by default', value: 'No' }, { label: 'Shown to the customer', value: 'Yes' }],
    warnings: i === 3 ? ['An item with this name is already on this price list.'] : [],
    appName: 'Claude',
    expiresLabel: '12:44 PM',
    batchable: true,
    group: 'New price book items',
  })),
  { id: 'b99', title: 'Start a draft invoice', summary: null, lines: [{ label: 'Customer', value: 'Hall, Dana' }, { label: 'Total', value: '$1,240.00' }], warnings: [], appName: 'Claude', expiresLabel: '12:51 PM', batchable: false, group: 'Other changes' },
]
