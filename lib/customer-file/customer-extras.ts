/**
 * What the Customer File needs for a customer's own records (Properties card, customer Details card, Customer documents),
 * in one place for the deal Overview, the Files tab and the no-deal customer page. Server only.
 */
import { loadAgreementStatuses } from '@/lib/development-agreements-db'
import { maySendForms } from '@/lib/signing/access'
import type { AgreementStatus } from '@/lib/development-agreements'
import type { SupabaseClient } from '@supabase/supabase-js'
import { perRequest } from '@/lib/per-request'

import { resolveCustomerAccess, type CustomerAccess } from '@/lib/customer-file/customer-access'
import { loadCustomFieldDefinitions, loadCustomFieldValues } from '@/lib/custom-fields-db'
import { definitionsForViewer, valuesForViewer, type CustomFieldDefinition } from '@/lib/custom-fields'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { listDevelopmentsForCustomer } from '@/lib/developments-db'
import { activeTrades, loadOrgTrades } from '@/lib/org-trades'
import { loadAreaMeasurements, loadDealGutter, type AreaMeasurementRow } from '@/lib/area-measure-db'
import { gutterFromRow, type GutterMeasurement } from '@/lib/gutter-measure'
import { canOpenDeal } from '@/lib/threads/api'
import { loadDeal } from '@/lib/threads/get-thread'
import { categoryScopeOf } from '@/lib/category-scope'
import { resolveOpsAccess } from '@/lib/ops-access'
import { orgDb } from '@/lib/supabase/org-db'
import { loadCustomerProperties } from '@/lib/properties-db'
import { propertyDisplayName, type Property } from '@/lib/properties'
import { isFieldRole, isOwnRecordsOnly, seesCompanyJobBoard, type ThreadViewer } from '@/lib/threads/visibility'

export type CustomerExtras = {
  access: CustomerAccess
  propertiesReady: boolean
  properties: Property[]
  propertyOptions: Array<{ id: string; name: string }>
  customerFields: CustomFieldDefinition[]
  propertyFields: CustomFieldDefinition[]
  customerValues: Record<string, unknown>
  /** Show the Service plans card: the company uses service plans and the viewer works the job board. The API decides what they may do. */
  servicePlans: boolean
  /** Yard measurement card (lawn & landscape companies only; null = the company doesn't use it). */
  areaMeasure: { rows: AreaMeasurementRow[]; canMeasure: boolean } | null
  /** Measure gutters (switch `gutterMeasure`): one entry per open deal, else the customer itself. */
  gutters?: { canMeasure: boolean; entries: Array<{ opportunityId: string | null; label: string | null; latest: GutterMeasurement | null }> } | null
  /** Developments + lots (property tools on, viewer may edit): the company's development names and trades for the property form and "Add lots". Null = off. */
  lots: { developments: string[]; trades: Array<{ slug: string; label: string }>; canCreateJobs: boolean; /** This builder's development agreement status per development (`developmentKey`). */ agreements: Record<string, AgreementStatus>; canSendAgreement: boolean; /** The viewer may open Jobs → Developments (the board page's own rule: job-board access, not a field role, not limited to some work categories). */ canOpenBoard: boolean } | null
}

/**
 * What the viewer's ops rights allow here, from ONE read of their user row (resolveOpsAccess): making lot jobs
 * (`canMakeLotJobs`, the same rule the server applies in lotJobsRefusal) and opening the Developments board (`canJobBoard`, not a field role, not
 * limited to some work categories: the same three checks app/ops/developments/page.tsx makes). A failed read says no to both.
 */
async function opsRights(admin: SupabaseClient, viewer: ThreadViewer): Promise<{ canCreateJobs: boolean; canOpenBoard: boolean }> {
  const none = { canCreateJobs: false, canOpenBoard: false }
  const { data } = await orgDb(admin, viewer.orgId).from('users').select('*').eq('id', viewer.userId).maybeSingle()
  if (!data) return none
  const profile = data as { role: string; custom_role_id?: string | null }
  const access = await resolveOpsAccess(admin, viewer.userId, profile).catch(() => null)
  if (!access) return none
  return { canCreateJobs: access.canMakeLotJobs && !categoryScopeOf(profile).limited, canOpenBoard: access.canJobBoard && !isFieldRole(viewer) && !categoryScopeOf(profile).limited }
}

/** The one Send-a-form gate (maySendForms). A failed read says no. */
async function canSendAgreementFor(admin: SupabaseClient, viewer: ThreadViewer): Promise<boolean> {
  const { data } = await orgDb(admin, viewer.orgId).from('users').select('role, custom_role_id').eq('id', viewer.userId).maybeSingle()
  if (!data) return false
  return maySendForms(admin, viewer.orgId, { id: viewer.userId, ...(data as { role: string; custom_role_id?: string | null }) }).catch(() => false)
}

/** The customer's gutter lines: each deal the viewer may open (that deal's own measurement), else the customer's newest. */
async function loadCustomerGutters(admin: SupabaseClient, viewer: ThreadViewer, customerId: string, canMeasure: boolean): Promise<CustomerExtras['gutters']> {
  const { data, error } = await orgDb(admin, viewer.orgId).from('opportunities').select('id, status').eq('customer_id', customerId).neq('status', 'lost').order('created_at', { ascending: false }).limit(5)
  if (error) return null
  const deals = (await Promise.all(((data ?? []) as Array<{ id: string }>).map((d) => loadDeal(admin, viewer.orgId, d.id, viewer.categoryScope)))).filter((d): d is NonNullable<typeof d> => !!d && canOpenDeal(viewer, d))
  const entries = await Promise.all(
    deals.map(async (d) => ({ opportunityId: d.id as string | null, label: deals.length > 1 ? d.address_text ?? null : null, latest: await loadDealGutter(admin, viewer.orgId, d.id) }))
  )
  if (entries.length === 0) {
    const { rows } = await loadAreaMeasurements(admin, viewer.orgId, { customerId }, 1, 'gutter')
    entries.push({ opportunityId: null, label: null, latest: rows[0] ? gutterFromRow(rows[0]) : null })
  }
  return { canMeasure, entries }
}

/** Who is shown the service plan and service invoice cards (the invoices API still gates what they may do). */
export function seesServicePlanCards(viewer: ThreadViewer): boolean {
  return seesCompanyJobBoard(viewer) || (viewer.jobEdit && !isOwnRecordsOnly(viewer))
}

/** null = the viewer may not read this customer's records (or no such customer in their company). */
export async function loadCustomerExtras(admin: SupabaseClient, viewer: ThreadViewer, customerId: string): Promise<CustomerExtras | null> {
  const access = await resolveCustomerAccess(admin, viewer, customerId)
  if (!access?.read) return null
  const [props, defs, values, plansOn, areaOn, lotsOn] = await Promise.all([
    loadCustomerProperties(admin, viewer.orgId, customerId, { includeInactive: true, accessNotes: access.accessNotes }),
    loadCustomFieldDefinitions(admin, viewer.orgId),
    loadCustomFieldValues(admin, viewer.orgId, 'customer', customerId),
    seesServicePlanCards(viewer) ? isOrgFeatureOn(viewer.orgId, 'servicePlans') : Promise.resolve(false),
    isOrgFeatureOn(viewer.orgId, 'areaMeasure'),
    access.edit ? isOrgFeatureOn(viewer.orgId, 'projectTools') : Promise.resolve(false),
  ])
  const rights = lotsOn ? await opsRights(admin, viewer) : null
  const lots = lotsOn
    ? {
        developments: (await listDevelopmentsForCustomer(admin, viewer.orgId, customerId)).map((d) => d.name),
        trades: activeTrades(await loadOrgTrades(admin, viewer.orgId)).map((t) => ({ slug: t.slug, label: t.label })),
        canCreateJobs: rights?.canCreateJobs ?? false,
        agreements: Object.fromEntries(Array.from(await loadAgreementStatuses(admin, viewer.orgId, customerId).catch(() => new Map<string, AgreementStatus>())).map(([k, v]) => [k.split('|')[1] ?? k, v])),
        canSendAgreement: await canSendAgreementFor(admin, viewer),
        canOpenBoard: rights?.canOpenBoard ?? false,
      }
    : null
  // A failed read (e.g. the table is not there yet) hides the card; it never breaks the Customer File.
  const area = areaOn ? await loadAreaMeasurements(admin, viewer.orgId, { customerId }).catch(() => null) : null
  const gutters = (await isOrgFeatureOn(viewer.orgId, 'gutterMeasure')) ? await loadCustomerGutters(admin, viewer, customerId, access.edit).catch(() => null) : null
  // Field roles see only fields marked visible to them (lib/custom-fields.ts definitionsForViewer) — values included.
  const visible = definitionsForViewer(defs.definitions, isFieldRole(viewer))
  const propertyFields = visible.filter((d) => d.entity === 'property')
  return {
    access,
    propertiesReady: props.ready,
    properties: props.properties.map((p) => ({ ...p, custom_fields: valuesForViewer(p.custom_fields, propertyFields) })),
    propertyOptions: props.properties.filter((p) => p.active).map((p) => ({ id: p.id, name: propertyDisplayName(p) })),
    customerFields: visible.filter((d) => d.entity === 'customer'),
    propertyFields,
    customerValues: valuesForViewer(values, visible.filter((d) => d.entity === 'customer')),
    servicePlans: plansOn,
    areaMeasure: area && area.ready ? { rows: area.rows, canMeasure: access.edit } : null,
    gutters,
    lots,
  }
}

/** What the file header's "+ Add property" needs and nothing more (the full read below also loads field values, service plans, yard measures, lots tools and agreements). */
export type HeaderExtras = Pick<CustomerExtras, 'access' | 'propertiesReady' | 'properties' | 'propertyFields' | 'lots'>

/**
 * The slim read for the deal header, which renders on EVERY deal page load (Overview closed or not): access, the property list and the
 * property field definitions (the add dialog shows them), and for a property-tools company only the development names (the dialog's
 * Development pick-list). The Add lots tools (trades, job rights, agreements) are left to the Properties card in Overview.
 * null = the viewer may not read this customer. The Overview's full read stays {@link loadCustomerExtrasOnce}.
 */
export async function loadHeaderExtras(admin: SupabaseClient, viewer: ThreadViewer, customerId: string): Promise<HeaderExtras | null> {
  const access = await resolveCustomerAccess(admin, viewer, customerId)
  if (!access?.read) return null
  const [props, defs, lotsOn] = await Promise.all([
    loadCustomerProperties(admin, viewer.orgId, customerId, { includeInactive: true, accessNotes: access.accessNotes }),
    loadCustomFieldDefinitions(admin, viewer.orgId),
    access.edit ? isOrgFeatureOn(viewer.orgId, 'projectTools') : Promise.resolve(false),
  ])
  const propertyFields = definitionsForViewer(defs.definitions, isFieldRole(viewer)).filter((d) => d.entity === 'property')
  const lots = lotsOn ? { developments: (await listDevelopmentsForCustomer(admin, viewer.orgId, customerId)).map((d) => d.name), trades: [], canCreateJobs: false, agreements: {}, canSendAgreement: false, canOpenBoard: false } : null
  return {
    access,
    propertiesReady: props.ready,
    properties: props.properties.map((p) => ({ ...p, custom_fields: valuesForViewer(p.custom_fields, propertyFields) })),
    propertyFields,
    lots,
  }
}

const headerCache = perRequest(() => new Map<string, Promise<HeaderExtras | null>>())

/** {@link loadHeaderExtras} once per server render: the file's Property card and Files card share one read. */
export function loadHeaderExtrasOnce(admin: SupabaseClient, viewer: ThreadViewer, customerId: string): Promise<HeaderExtras | null> {
  const cache = headerCache()
  const key = `${viewer.orgId}|${viewer.userId}|${customerId}`
  const hit = cache.get(key)
  if (hit) return hit
  const read = loadHeaderExtras(admin, viewer, customerId)
  cache.set(key, read)
  read.catch(() => cache.delete(key))
  return read
}

const renderCache = perRequest(() => new Map<string, Promise<CustomerExtras | null>>())

/**
 * {@link loadCustomerExtras} once per server render: the file header (a builder's Add lots) and the Overview share one read. The key
 * carries the viewer, so two people never share an answer. A rejected read is dropped from the memo so a retry can try again.
 */
export function loadCustomerExtrasOnce(admin: SupabaseClient, viewer: ThreadViewer, customerId: string): Promise<CustomerExtras | null> {
  const cache = renderCache()
  const key = `${viewer.orgId}|${viewer.userId}|${customerId}`
  const hit = cache.get(key)
  if (hit) return hit
  const read = loadCustomerExtras(admin, viewer, customerId)
  cache.set(key, read)
  read.catch(() => cache.delete(key))
  return read
}
