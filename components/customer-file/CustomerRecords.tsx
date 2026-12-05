import CustomFieldsCard from '@/components/custom-fields/CustomFieldsCard'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import CustomerDocumentsCard from '@/components/customer-file/CustomerDocumentsCard'
import PropertiesCard from '@/components/customer-file/PropertiesCard'
import YardMeasureCard from '@/components/area-measure/YardMeasureCard'
import ServicePlansCard from '@/components/service-plans/ServicePlansCard'
import CustomerInvoicesCard from '@/components/billing/CustomerInvoicesCard'
import { loadCustomerDocuments } from '@/lib/customer-documents'
import type { CustomerExtras } from '@/lib/customer-file/customer-extras'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * A customer's own records on the Customer File (server components; data from lib/customer-file/customer-extras.ts).
 * Every card renders nothing — or one small "add" link for people who may edit — when the company doesn't use it.
 */
export function CustomerRecords({ customerId, extras, opportunityId, builder = false }: { customerId: string; extras: CustomerExtras; opportunityId?: string | null; /** A builder customer: the Properties / Developments card comes first (with Add lots as a button in its header). */ builder?: boolean }) {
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
    />
  )
  return (
    <>
      {builder ? properties : null}
      <CustomFieldsCard entity="customer" recordId={customerId} definitions={extras.customerFields} initialValues={extras.customerValues} canEdit={extras.access.edit} title="Customer details" />
      {builder ? null : properties}
      {extras.areaMeasure ? (
        <YardMeasureCard customerId={customerId} opportunityId={opportunityId} rows={extras.areaMeasure.rows} properties={extras.propertyOptions} canMeasure={extras.areaMeasure.canMeasure} />
      ) : null}
      {extras.servicePlans ? <ServicePlansCard customerId={customerId} /> : null}
      {/* Service invoices (no job): only billing staff see it — the card hides itself on 403 (lib/service-billing-access.ts). */}
      {extras.servicePlans ? <CustomerInvoicesCard customerId={customerId} /> : null}
    </>
  )
}

/** Customer-level documents (no job): the Files tab and the no-deal customer page. Not for pricing-barred roles. */
export async function CustomerDocuments({ customerId, orgId, extras }: { customerId: string; orgId: string; extras: CustomerExtras }) {
  if (!extras.access.documents) return null
  const docs = await loadCustomerDocuments(createServiceClient(), orgId, customerId)
  const portalOn = await isOrgFeatureOn(orgId, 'customerPortal')
  return <CustomerDocumentsCard customerId={customerId} initial={docs} canUpload={extras.access.editDocuments} properties={extras.propertyOptions} portalOn={portalOn} />
}
