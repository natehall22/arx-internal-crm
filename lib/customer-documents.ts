/**
 * Customer-level documents: contracts, agreements, insurance certificates, site maps — anything filed on a CUSTOMER (and
 * optionally one of their properties) with no job. Stored exactly like job documents (table `documents`, bucket
 * project-files, the same register → direct upload → finalize flow), with `job_id` NULL and `customer_id` set; the path
 * is `buildCustomerDocumentStoragePath` (lib/files/storage.ts). Server only. Access: lib/customer-file/customer-access.ts
 * (`documents` / `editDocuments`), checked by the routes under /api/customers/[id]/documents.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

export { CUSTOMER_DOCUMENT_CATEGORIES, isCustomerDocumentCategory } from '@/lib/customer-document-categories'
import { isCostFile } from '@/lib/files/cost-files'
import { isPropertiesNotReadyError } from '@/lib/properties'
import { orgDb } from '@/lib/supabase/org-db'
import { visibleCustomerDocIds, type CustomerDocLink, type OwnScope } from '@/lib/closer-scope'

export function customerDocumentFolder(orgId: string, customerId: string): string {
  return `${orgId}/customers/${customerId}/documents`
}

export type CustomerDocument = {
  id: string
  title: string | null
  filename: string
  category: string
  mime_type: string | null
  file_size: number | null
  property_id: string | null
  /** Shown to the customer in their portal (migration 202611120060). */
  shared_with_customer: boolean
  /** A supplier's receipt or bill (lib/files/cost-files.ts): never shown to a customer, so no switch. */
  cost_file?: boolean
  /** Set on a contract signed in another tool and imported (Move signed documents, migration 202611190010): read-only, never re-rendered. */
  import_source: string | null
  created_at: string
}

const COLS = 'id, title, filename, category, mime_type, file_size, created_at'
/** What ties a document to one piece of work (read for the closers' rule; never sent to the browser). */
const LINK_COLS = 'storage_path, linked_record_type, linked_record_id, document_role'

/**
 * May this person see supplier cost files? Asked only when one is there: deleting a job leaves its files with no job, so its receipts
 * land among the customer's documents. Absent = no (hidden).
 */
export type SeesCosts = () => Promise<boolean>

/** The customer's own documents (no job), newest first. property_id is read only once the properties migration is in. */
/** `strict`: a failed read throws, so the caller can say so instead of showing no documents. */
export async function loadCustomerDocuments(admin: SupabaseClient, orgId: string, customerId: string, own?: OwnScope, opts?: { strict?: boolean; seesCosts?: SeesCosts }): Promise<CustomerDocument[]> {
  const base = () =>
    orgDb(admin, orgId).from('documents')
  const run = (cols: string) =>
    base().select(`${cols}, ${LINK_COLS}`).eq('customer_id', customerId).is('job_id', null).is('deleted_at', null).order('created_at', { ascending: false }).limit(200)
  // Newest columns first; each older shape is what a database without the later migration answers with.
  let { data, error } = await run(`${COLS}, property_id, shared_with_customer, import_source`)
  if (error) ({ data, error } = await run(`${COLS}, property_id, shared_with_customer`))
  if (error) ({ data, error } = await run(`${COLS}, property_id`))
  if (error && isPropertiesNotReadyError(error)) ({ data, error } = await run(COLS))
  if (error) {
    console.error('[customer-documents] load failed', error)
    if (opts?.strict) throw new Error('Could not load the customer’s documents')
    return []
  }
  let rows = (data ?? []) as Array<Record<string, unknown>>
  if (rows.some(isCostFile) && !(await opts?.seesCosts?.())) rows = rows.filter((r) => !isCostFile(r))
  // Closers: documents tied to another rep's work are not shown (lib/closer-scope.ts).
  if (own?.scoped) {
    const ok = await visibleCustomerDocIds(admin, own, customerId, rows as unknown as CustomerDocLink[])
    rows = rows.filter((r) => ok.has(String(r.id)))
  }
  return rows.map((r) => ({
    id: String(r.id),
    title: (r.title as string | null) ?? null,
    filename: String(r.filename ?? 'file'),
    category: String(r.category ?? 'misc'),
    mime_type: (r.mime_type as string | null) ?? null,
    file_size: typeof r.file_size === 'number' ? r.file_size : null,
    property_id: (r.property_id as string | null) ?? null,
    shared_with_customer: r.shared_with_customer === true,
    ...(isCostFile(r) ? { cost_file: true } : {}),
    import_source: (r.import_source as string | null) ?? null,
    created_at: String(r.created_at ?? ''),
  }))
}

/** One live customer-level document of this customer (for download), or null. */
export async function findCustomerDocument(admin: SupabaseClient, orgId: string, customerId: string, documentId: string, own?: OwnScope, seesCosts?: SeesCosts): Promise<{ id: string; storage_path: string } | null> {
  if (typeof documentId !== 'string' || !documentId) return null
  const { data } = await orgDb(admin, orgId)
    .from('documents')
    .select(`id, category, ${LINK_COLS}`)
    .eq('id', documentId)
    .eq('customer_id', customerId)
    .is('job_id', null)
    .is('deleted_at', null)
    .maybeSingle()
  const row = data as ({ id: string; storage_path: string | null } & CustomerDocLink) | null
  if (!row?.storage_path) return null
  if (isCostFile(row) && !(await seesCosts?.())) return null
  // Closers: another rep's document answers like one that does not exist.
  if (own?.scoped && !(await visibleCustomerDocIds(admin, own, customerId, [row])).has(row.id)) return null
  return { id: row.id, storage_path: row.storage_path }
}
