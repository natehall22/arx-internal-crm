import { COST_FILE_CATEGORY, isCostFile } from '@/lib/files/cost-files'

export type LinkedRecordType = 'contract' | 'change_order' | null

export type DocumentRole =
  | 'draft'
  | 'signed_executed'
  | 'supporting_attachment'
  | 'customer_copy'
  | 'internal_copy'
  | null

export type DocumentStatus = 'active' | 'superseded' | 'void' | 'archived'

export interface DocumentRowForVersioning {
  id: string
  org_id: string
  job_id: string | null
  customer_id: string | null
  linked_record_type: LinkedRecordType
  linked_record_id: string | null
  document_role: DocumentRole
  category: string
  title: string | null
  description: string | null
  is_protected: boolean
  version: number
  storage_path?: string | null
  /** Customer portal "Show to customer". Missing (column not yet applied / not selected) = not shared. */
  shared_with_customer?: boolean | null
}

/** Postgres 42703 / PostgREST PGRST204: the column is not there yet (migration not applied). */
export function isMissingColumnError(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false
  return error.code === '42703' || error.code === 'PGRST204' || /column .* does not exist/i.test(error.message ?? '')
}

/** The columns Replace Version reads from the version it replaces (both replace routes). */
export const REPLACE_SOURCE_BASE_COLUMNS =
  'id, org_id, job_id, customer_id, linked_record_type, linked_record_id, document_role, category, title, description, is_protected, version, storage_path'

/**
 * The version being replaced, read with its share tick. `shared_with_customer` only exists once the customer-portal
 * migration is applied: on a missing-column error it reads again without it (nothing shared). Only an ACTIVE version
 * can be replaced; an older or removed one answers null.
 */
export async function loadReplaceSource(
  supabase: { from: (t: string) => any },
  args: { orgId: string; jobId: string; documentId: string; /** 'superseded': only to put back one that has nothing after it (lib/files/replace-version.ts replaceDoor). */ status?: 'active' | 'superseded' }
): Promise<DocumentRowForVersioning | null> {
  const read = (cols: string) =>
    supabase
      .from('documents')
      .select(cols)
      .eq('id', args.documentId)
      .eq('org_id', args.orgId)
      .eq('job_id', args.jobId)
      .eq('status', args.status ?? 'active')
      .is('deleted_at', null)
      .maybeSingle()
  let { data, error } = await read(`${REPLACE_SOURCE_BASE_COLUMNS}, shared_with_customer`)
  // Only a missing column reads again without the tick; any other error fails the replace (never a silent unshare).
  if (error && isMissingColumnError(error)) ({ data, error } = await read(REPLACE_SOURCE_BASE_COLUMNS))
  if (error) throw new Error(error.message || 'Could not read the document')
  if (!data) return null
  return data as DocumentRowForVersioning
}

export function shouldAutoProtectDocument(args: {
  linkedRecordType: LinkedRecordType
  documentRole: DocumentRole
}) {
  return (
    args.linkedRecordType !== null &&
    (args.linkedRecordType === 'contract' || args.linkedRecordType === 'change_order') &&
    args.documentRole === 'signed_executed'
  )
}

export function createInitialDocumentInsert(args: {
  orgId: string
  jobId?: string | null
  customerId?: string | null
  linkedRecordType?: LinkedRecordType
  linkedRecordId?: string | null
  documentRole?: DocumentRole
  storagePath: string
  filename: string
  fileSize?: number | null
  mimeType?: string | null
  category: string
  title?: string | null
  description?: string | null
  /** Null = no signed-in person (a crew phone link). */
  uploadedBy: string | null
  versionNote?: string | null
}) {
  const linkedRecordType = args.linkedRecordType ?? null
  const documentRole = args.documentRole ?? null
  const isProtected = shouldAutoProtectDocument({
    linkedRecordType,
    documentRole,
  })

  return {
    org_id: args.orgId,
    job_id: args.jobId ?? null,
    customer_id: args.customerId ?? null,
    linked_record_type: linkedRecordType,
    linked_record_id: args.linkedRecordId ?? null,
    document_role: documentRole,
    storage_path: args.storagePath,
    filename: args.filename,
    file_size: args.fileSize ?? null,
    mime_type: args.mimeType ?? null,
    category: args.category,
    title: args.title ?? null,
    description: args.description ?? null,
    status: 'active' as DocumentStatus,
    is_protected: isProtected,
    version: 1,
    parent_document_id: null,
    version_note: args.versionNote ?? null,
    uploaded_by: args.uploadedBy,
  }
}

// Alias used by API handlers for clearer intent.
export const newDocumentInsert = createInitialDocumentInsert

export function createReplacementDocumentVersion(args: {
  previous: DocumentRowForVersioning
  storagePath: string
  filename: string
  fileSize?: number | null
  mimeType?: string | null
  uploadedBy: string
  versionNote?: string | null
}) {
  const inheritedProtected =
    args.previous.is_protected ||
    shouldAutoProtectDocument({
      linkedRecordType: args.previous.linked_record_type,
      documentRole: args.previous.document_role,
    })

  return {
    newDocumentInsert: {
      org_id: args.previous.org_id,
      job_id: args.previous.job_id,
      customer_id: args.previous.customer_id,
      linked_record_type: args.previous.linked_record_type,
      linked_record_id: args.previous.linked_record_id,
      document_role: args.previous.document_role,
      storage_path: args.storagePath,
      filename: args.filename,
      file_size: args.fileSize ?? null,
      mime_type: args.mimeType ?? null,
      // A cost file stays one, whatever its label was changed to.
      category: isCostFile(args.previous) ? COST_FILE_CATEGORY : args.previous.category,
      title: args.previous.title,
      description: args.previous.description,
      status: 'active' as DocumentStatus,
      is_protected: inheritedProtected,
      version: args.previous.version + 1,
      parent_document_id: args.previous.id,
      version_note: args.versionNote ?? null,
      uploaded_by: args.uploadedBy,
      // A new version of a shared file stays shared (the portal lists only the active version). Sent only when true, so the
      // insert never names the column before the portal migration is applied. Never on a supplier cost file.
      ...(args.previous.shared_with_customer === true && !isCostFile(args.previous) ? { shared_with_customer: true } : {}),
    },
    previousDocumentUpdate: {
      status: 'superseded' as DocumentStatus,
    },
  }
}

export function buildSoftDeleteDocumentUpdate(args: {
  deletedBy: string
  reason?: string | null
}) {
  return {
    status: 'archived' as DocumentStatus,
    deleted_at: new Date().toISOString(),
    deleted_by: args.deletedBy,
    deletion_reason: args.reason ?? null,
  }
}
