import { isSuperAdmin } from '@/lib/super-admin'
import type * as React from 'react'

import CheckupSettingsCard from '@/components/admin/CheckupSettingsCard'
import CrewIncentivesSettingsCard from '@/components/admin/CrewIncentivesSettingsCard'
import DailyWelcomeSettingsCard from '@/components/admin/DailyWelcomeCard'
import ReviewLinkCard from '@/components/admin/ReviewLinkCard'
import JobCatchUpSettingsCard from '@/components/admin/JobCatchUpSettingsCard'
import OnlinePaymentsCard from '@/components/admin/OnlinePaymentsCard'
import AutoDraftInvoiceCard from '@/components/admin/AutoDraftInvoiceCard'
import PaymentTermsCard from '@/components/admin/PaymentTermsCard'
import ReportLinksCard from '@/components/admin/ReportLinksCard'
import OrgFeaturesCard from '@/components/admin/OrgFeaturesCard'
import OrgProfileCard from '@/components/admin/OrgProfileCard'
import ProposalContentCard from '@/components/admin/ProposalContentCard'
import AgreementNameCard from '@/components/admin/AgreementNameCard'
import QuickBooksActivityCard from '@/components/admin/QuickBooksActivityCard'
import QuickBooksSetup from '@/components/admin/QuickBooksSetup'
import QuoteApprovalCard from '@/components/admin/QuoteApprovalCard'
import QuotePriceLockCard from '@/components/admin/QuotePriceLockCard'
import QuoteMarginCard from '@/components/admin/QuoteMarginCard'
import ColorCodingCard from '@/components/admin/ColorCodingCard'
import CompanyLookCard from '@/components/admin/CompanyLookCard'
import CustomerButtonCard from '@/components/admin/CustomerButtonCard'
import InsuranceClaimsSettingsCard from '@/components/admin/InsuranceClaimsSettingsCard'
import SalesTaxCard from '@/components/admin/SalesTaxCard'
import SoftWashSettingsCard from '@/components/admin/SoftWashSettingsCard'
import SoftWashSubOwedCard from '@/components/admin/SoftWashSubOwedCard'
import SigningSettingsCard from '@/components/admin/SigningSettingsCard'
import NightlyScheduleCard from '@/components/service-plans/NightlyScheduleCard'
import HourlyBillingSettingsCard from '@/components/billing/HourlyBillingSettingsCard'
import PackagesCard from '@/components/service-plans/PackagesCard'
import AfterPhotosSettingsCard from '@/components/service-plans/AfterPhotosSettingsCard'
import FleetSettingsCard from '@/components/equipment/FleetSettingsCard'
import JobChecklistTemplatesCard from '@/components/ops/JobChecklistTemplatesCard'
import ServicePlanTemplatesCard from '@/components/service-plans/ServicePlanTemplatesCard'
import type { User } from '@/lib/types/database'
import { loadCheckupSettings } from '@/lib/checkups'
import { loadDailyWelcomeSettings } from '@/lib/daily-welcome-server'
import { canEditCheckupSettings } from '@/lib/checkups-settings'
import { INDUSTRY_PROFILES } from '@/lib/industry-profiles'
import { loadJobCatchUpSettings } from '@/lib/job-catch-up-db'
import { canEditJobCatchUpSettings } from '@/lib/job-catch-up-settings'
import { loadOrgEntitlements, resolveOrgEntitlements } from '@/lib/org-features'
import { agreementNameWhere } from '@/lib/contracts/terms'
import { getOrgBrand, usesOriginalCompanyAssets } from '@/lib/org-brand'
import { builtInContractsAvailable, type ResolvedOrgProfile } from '@/lib/org-profile'
import { loadOrgSalesTax } from '@/lib/sales-tax-server'
import { createServiceClient } from '@/lib/supabase/service'
import { orgTimeZone } from '@/lib/timezone'
import { readCompanyLook, readCustomerButton } from '@/lib/company-look'
import { readColorOverrides } from '@/lib/color-code'
import { orderedCategories } from '@/lib/categories'
import { loadOrgCategories } from '@/lib/categories-db'
import { loadOrgTrades, orderedTrades } from '@/lib/org-trades'

export type SectionCtx = { profile: User; orgProfile: ResolvedOrgProfile; admin: ReturnType<typeof createServiceClient> }

export type SectionCard = { anchor: string; render: (c: SectionCtx) => Promise<React.ReactNode> | React.ReactNode }
export type SectionPage = { subtitle: string; cards: SectionCard[] }

/**
 * Topic page slug -> the cards on it, in order. WHO sees a card is not decided here: it is the hub entry with href
 * `/admin/s/<page>#<anchor>` in lib/settings-registry.ts (access + feature + profile), so the menu and the page cannot disagree.
 * A page with no visible card is a 404. The same entry's title/description in the hub also names the page.
 */
export const SECTION_PAGES: Record<string, SectionPage> = {
  company: {
    subtitle: 'Your type of business, which parts of the app are on, the look, the daily welcome and your Google review link.',
    cards: [
      {
        anchor: 'industry-profile',
        render: ({ orgProfile }) => (
          <OrgProfileCard
            current={{ id: orgProfile.id, label: orgProfile.label, description: INDUSTRY_PROFILES[orgProfile.id].description, unknownStoredId: orgProfile.unknownStoredId }}
          />
        ),
      },
      {
        anchor: 'features',
        // The plan (set by the platform owner): features it leaves out show as "Not in your plan". A read error = nothing entitled.
        render: async ({ admin, profile, orgProfile }) => (
          <OrgFeaturesCard initial={orgProfile.features} entitled={await loadOrgEntitlements(admin, profile.org_id).catch(() => resolveOrgEntitlements({}))} />
        ),
      },
      {
        anchor: 'look',
        render: async ({ admin, profile }) => {
          const { data } = await admin.from('orgs').select('settings').eq('id', profile.org_id).maybeSingle()
          return <CompanyLookCard initial={readCompanyLook((data as { settings?: unknown } | null)?.settings)} />
        },
      },
      {
        anchor: 'customer-color',
        render: async ({ admin, profile }) => {
          const { data } = await admin.from('orgs').select('settings').eq('id', profile.org_id).maybeSingle()
          return <CustomerButtonCard initial={readCustomerButton((data as { settings?: unknown } | null)?.settings)} />
        },
      },
      {
        anchor: 'colors',
        render: async ({ admin, profile }) => {
          const [trades, categories, { data }] = await Promise.all([
            loadOrgTrades(admin, profile.org_id),
            loadOrgCategories(admin, profile.org_id),
            admin.from('orgs').select('settings').eq('id', profile.org_id).maybeSingle(),
          ])
          const pick = (list: Array<{ slug: string; label: string }>) => list.map(({ slug, label }) => ({ slug, label }))
          return (
            <ColorCodingCard
              trades={pick(orderedTrades(trades))}
              categories={pick(orderedCategories(categories))}
              initial={readColorOverrides((data as { settings?: unknown } | null)?.settings)}
            />
          )
        },
      },
      {
        anchor: 'daily-welcome',
        render: async ({ admin, profile }) => <DailyWelcomeSettingsCard initialEnabled={(await loadDailyWelcomeSettings(admin, profile.org_id)).enabled} />,
      },
      {
        anchor: 'google-review',
        render: async ({ admin, profile }) => {
          const { data } = await admin.from('orgs').select('settings').eq('id', profile.org_id).maybeSingle()
          const stored = (data as { settings?: Record<string, unknown> | null } | null)?.settings?.google_review_url
          return <ReviewLinkCard initialUrl={typeof stored === 'string' ? stored : ''} />
        },
      },
    ],
  },
  payments: {
    subtitle: 'Sales tax, payment terms, online payments, QuickBooks and hourly billing.',
    cards: [
      { anchor: 'sales-tax', render: async ({ admin, profile, orgProfile }) => <SalesTaxCard initial={await loadOrgSalesTax(admin, profile.org_id)} proposalWord={orgProfile.terms.proposal} /> },
      { anchor: 'payment-terms', render: () => <PaymentTermsCard /> },
      { anchor: 'online-payments', render: () => <OnlinePaymentsCard /> },
      {
        anchor: 'quickbooks',
        render: () => (
          <>
            <QuickBooksSetup />
            <QuickBooksActivityCard />
          </>
        ),
      },
      { anchor: 'hourly-billing', render: () => <HourlyBillingSettingsCard /> },
      { anchor: 'auto-draft-invoice', render: () => <AutoDraftInvoiceCard /> },
    ],
  },
  quotes: {
    subtitle: 'Proposal wording, quote links and deposits, and the e-sign notice and reminders.',
    cards: [
      { anchor: 'proposal-content', render: ({ orgProfile }) => <ProposalContentCard proposalWord={orgProfile.terms.proposal} /> },
      { anchor: 'quotes', render: () => <QuoteApprovalCard /> },
      { anchor: 'price-lock', render: () => <QuotePriceLockCard /> },
      { anchor: 'margin-travel', render: () => <QuoteMarginCard /> },
      { anchor: 'signing', render: () => <SigningSettingsCard /> },
      {
        anchor: 'agreement-name',
        render: async ({ admin, profile, orgProfile }) => {
          const builtIn = builtInContractsAvailable(orgProfile, usesOriginalCompanyAssets(await getOrgBrand(admin, profile.org_id)))
          return <AgreementNameCard initialName={orgProfile.terms.agreement} where={agreementNameWhere({ builtIn, quoteApproval: orgProfile.features.quoteApproval })} />
        },
      },
      { anchor: 'report-links', render: () => <ReportLinksCard /> },
    ],
  },
  jobs: {
    subtitle: 'Service plans, job catch-up, customer checkups and crew incentives.',
    cards: [
      {
        anchor: 'plan-templates',
        // Companies with project tools get the nightly card as its own entry (they may have no service plans).
        // The nightly card is owners only (its own entry is `superAdmin`): admins now see this anchor for plan templates, so it must not ride along for them.
        render: ({ orgProfile, profile }) => (
          <>
            <ServicePlanTemplatesCard />
            {orgProfile.features.projectTools || !isSuperAdmin(profile) ? null : <NightlyScheduleCard />}
          </>
        ),
      },
      { anchor: 'packages', render: () => <PackagesCard /> },
      { anchor: 'after-photos', render: () => <AfterPhotosSettingsCard /> },
      { anchor: 'job-checklists', render: () => <JobChecklistTemplatesCard /> },
      {
        anchor: 'soft-wash',
        render: () => (
          <>
            <SoftWashSettingsCard />
            <SoftWashSubOwedCard />
          </>
        ),
      },
      { anchor: 'insurance-claims', render: () => <InsuranceClaimsSettingsCard /> },
      { anchor: 'nightly-schedule', render: () => <NightlyScheduleCard /> },
      {
        anchor: 'job-catch-up',
        render: async ({ admin, profile }) => {
          const catchUp = await loadJobCatchUpSettings(admin, profile.org_id)
          return <JobCatchUpSettingsCard initial={{ ...catchUp, canEdit: canEditJobCatchUpSettings(profile) }} />
        },
      },
      {
        anchor: 'checkups',
        render: async ({ admin, profile, orgProfile }) => {
          const [checkups, { data: activeUsers }, { data: orgRow }] = await Promise.all([
            loadCheckupSettings(admin, profile.org_id),
            admin.from('users').select('id, full_name').eq('org_id', profile.org_id).eq('active', true).order('full_name'),
            admin.from('orgs').select('timezone').eq('id', profile.org_id).maybeSingle(),
          ])
          const users = ((activeUsers ?? []) as Array<{ id: string; full_name: string | null }>).map((u) => ({ id: u.id, name: u.full_name || 'Unnamed user' }))
          return <CheckupSettingsCard initial={{ ...checkups, canEdit: canEditCheckupSettings(profile) }} users={users} timeZone={orgTimeZone(orgRow?.timezone)} terms={{ job: orgProfile.terms.job, jobs: orgProfile.terms.jobs }} />
        },
      },
      { anchor: 'crew-incentives', render: () => <CrewIncentivesSettingsCard /> },
      // Owners with the equipment switch on (the route answers 403 / feature-off otherwise and the card renders nothing).
      { anchor: 'fleet', render: () => <FleetSettingsCard /> },
    ],
  },
}
