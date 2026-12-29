import CustomFieldsCard from '@/components/custom-fields/CustomFieldsCard'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import CustomerDocumentsCard from '@/components/customer-file/CustomerDocumentsCard'
import PropertiesCard from '@/components/customer-file/PropertiesCard'
import CreateAddOnOpportunityButton from '@/components/customers/CreateAddOnOpportunityButton'
import GutterSummary from '@/components/area-measure/GutterSummary'
import YardMeasureCard from '@/components/area-measure/YardMeasureCard'
import ServicePlansCard from '@/components/service-plans/ServicePlansCard'
import CustomerInvoicesCard from '@/components/billing/CustomerInvoicesCard'
import { loadCustomerDocuments } from '@/lib/customer-documents'
import type { CustomerExtras, HeaderExtras } from '@/lib/customer-file/customer-extras'
import { groupMeasurementHistory, formatSqft } from '@/lib/area-measure'
import { formatDate } from '@/lib/format'
import { maySeeCustomerCostFiles } from '@/lib/cost-file-access'
import { createServiceClient } from '@/lib/supabase/service'

/** Each property's newest saved measurement for the builder's lot rows: id (to reopen it) and a short line ("Measured 4,210 sq ft · Dec 9"). */
function measuredByProperty(extras: CustomerExtras): Record<string, { id: string; text: string }> {
  const out: Record<string, { id: string; text: string }> = {}
  for (const g of groupMeasurementHistory(extras.areaMeasure?.rows ?? [])) {
    if (!g.propertyId) continue
    const sqft = g.latest.lawn_sqft + g.latest.bed_sqft
    out[g.propertyId] = { id: g.latest.id, text: `Measured ${sqft > 0 ? `${formatSqft(sqft)} · ` : ''}${formatDate(g.latest.created_at)}` }
  }
  return out
}

/**
 * A customer's own records on the Customer File (server components; data from lib/customer-file/customer-extras.ts).
 * Every card renders nothing — or one small "add" link for people who may edit — when the company doesn't use it.
 */
export function CustomerRecords({ customerId, extras, opportunityId, builder = false, builderChip, hideAddLots = false, headerAdd = false, hideInvoices = false }: { /** The deal file lists the invoices and has its own Billing card. */ hideInvoices?: boolean; customerId: string; extras: CustomerExtras; opportunityId?: string | null; /** The page header carries "+ Add property" (PropertyHeaderAdd): the card drops its own add button / link. */ headerAdd?: boolean; /** A builder customer: the Properties / Developments card comes first (with Add lots as a button in its header). */ builder?: boolean; /** The no-deal builder page: the category chip and the "N lots in M developments" line go in the card's header. */ builderChip?: string; /** The page header already carries Add lots (the deal file's bottom bar): the card hides its own. */ hideAddLots?: boolean }) {
  const properties = (
    <PropertiesCard
      customerId={customerId}
      initial={extras.properties}
      ready={extras.propertiesReady}
      canEdit={extras.access.edit}
      accessNotes={extras.access.accessNotes}
      propertyFields={extras.propertyFields}
      lots={extras.lots}
      builder={builder}
      builderChip={builderChip}
      hideAddLots={hideAddLots}
      canMeasure={!!extras.areaMeasure?.canMeasure}
      measured={builder ? measuredByProperty(extras) : undefined}
      opportunityId={opportunityId}
      headerAdd={headerAdd && !builder}
    />
  )
  return (
    <>
      {builder ? properties : null}
      <CustomFieldsCard entity="customer" recordId={customerId} definitions={extras.customerFields} initialValues={extras.customerValues} canEdit={extras.access.edit} title="Customer details" />
      {builder ? null : properties}
      {extras.areaMeasure && !builder ? (
        <YardMeasureCard customerId={customerId} opportunityId={opportunityId} rows={extras.areaMeasure.rows} properties={extras.propertyOptions} canMeasure={extras.areaMeasure.canMeasure} />
      ) : null}
      {/* A deal page shows its own gutter line (RecordGutters). */}
      {extras.gutters && !opportunityId && !builder ? (
        <section className="flex flex-col gap-4 rounded-ui border border-surface-line bg-surface p-4" data-testid="gutter-card">
          {/* roofing-ok: gutter words only show with the gutterMeasure switch on */}
          <h2 className="text-lg font-bold text-ink">Gutters</h2>
          {extras.gutters.entries.map((e) => (
            <GutterSummary
              key={e.opportunityId ?? 'customer'}
              label={e.label}
              latest={e.latest}
              canMeasure={extras.gutters!.canMeasure}
              href={`/tools/gutter-measure?customer_id=${customerId}${e.opportunityId ? `&opportunity_id=${e.opportunityId}` : ''}`}
            />
          ))}
        </section>
      ) : null}
      {extras.servicePlans ? <ServicePlansCard customerId={customerId} /> : null}
      {/* Service invoices (no job): only billing staff see it — the card hides itself on 403 (lib/service-billing-access.ts). */}
      {extras.servicePlans && !hideInvoices ? <CustomerInvoicesCard customerId={customerId} /> : null}
    </>
  )
}

/** Customer-level documents (no job): the Files tab and the no-deal customer page. Not for pricing-barred roles. */
export async function CustomerDocuments({ customerId, orgId, extras, profile }: { customerId: string; orgId: string; extras: CustomerExtras; profile: Parameters<typeof maySeeCustomerCostFiles>[1] }) {
  if (!extras.access.documents) return null
  const admin = createServiceClient()
  const docs = await loadCustomerDocuments(admin, orgId, customerId, extras.access.own, { seesCosts: () => maySeeCustomerCostFiles(admin, profile) })
  const portalOn = await isOrgFeatureOn(orgId, 'customerPortal')
  return <CustomerDocumentsCard customerId={customerId} initial={docs} canUpload={extras.access.editDocuments} properties={extras.propertyOptions} portalOn={portalOn} />
}

/**
 * The Customer File's header buttons beside the address, shown on page load even while Overview is closed:
 * "+ Add property" (+ "N properties" link) = the Properties card's header-only face (the same one add dialog, the same canEdit / ready /
 * display-mode rules; `property` false for a builder, where Add lots leads) and "New deal" = the one deal creator
 * (CreateAddOnOpportunityButton: asks which property first when there are 2+). Wraps on a phone; nothing to show = nothing rendered.
 */
export function HeaderAddActions({ customerId, customerName, extras, property, newDeal, propertiesHref, phoneInMore = false }: { /** The file header: on a phone these two are in its More menu. */ phoneInMore?: boolean; customerId: string; customerName: string | null; extras: HeaderExtras; property: boolean; newDeal: boolean; propertiesHref?: string }) {
  if (!property && !newDeal) return null
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="header-add-actions">
      {property ? (
        <PropertiesCard
          customerId={customerId}
          initial={extras.properties}
          ready={extras.propertiesReady}
          canEdit={extras.access.edit}
          accessNotes={extras.access.accessNotes}
          propertyFields={extras.propertyFields}
          lots={extras.lots}
          headerOnly
          phoneInMore={phoneInMore}
          propertiesHref={propertiesHref}
        />
      ) : null}
      {newDeal ? <CreateAddOnOpportunityButton customerId={customerId} customerName={customerName} inline phoneInMore={phoneInMore} /> : null}
    </div>
  )
}
