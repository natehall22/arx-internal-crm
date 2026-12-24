/**
 * A deal's signed agreements, the two places they live (docs/rules/quotes-and-signing.md → "Where signed agreements live"):
 *  - signed in the CRM: `order_form_contracts`, `status = 'completed'` (pending = never signed, voided = replaced), by `opportunity_id`;
 *  - signed before the CRM's signing tool: an uploaded PDF in `files`, `tag = 'contract'`, by `opportunity_id`.
 *
 * Read-only and org-scoped. It does NOT decide who may see them: callers check the person first (`resolveSignedDocBarred`
 * in lib/sales-doc-access.ts, plus their own record gate). A job's agreements come through `findJobSignedAgreementRows`
 * (lib/job-contract.ts: the job → contract rule) with the same columns; uploads by the job's resolved opportunity.
 * Used by the AI connector's get_customer / get_job_summary. The Customer File Files/Sales tabs and the opportunity page
 * still run their own inline `order_form_contracts` select (Known Redundancy KR-84).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'

/** Agreement columns a reader may need (money: `project_cost`; callers drop it for people who may not see job money). */
export const SIGNED_AGREEMENT_COLUMNS = [
  'id', 'opportunity_id', 'agreement_type', 'status', 'customer_signed_at', 'customer_print_name', 'customer_email', 'rep_name',
  'project_cost', 'pdf_url', 'pdf_storage_path', 'created_at', 'quote_approval_id',
]

export type SignedAgreementRow = {
  id: string
  opportunity_id: string | null
  agreement_type: string | null
  status: string
  customer_signed_at: string | null
  customer_print_name: string | null
  customer_email: string | null
  rep_name: string | null
  project_cost: number | string | null
  pdf_url: string | null
  pdf_storage_path: string | null
  created_at: string | null
  /** Set = an online quote approval, not a signed agreement. */
  quote_approval_id?: string | null
}

export type ContractUploadRow = { id: string; opportunity_id: string | null; file_name: string | null; storage_path: string | null; created_at: string | null }

const MAX = 20

/** Completed agreements on these deals, newest first. Null when the read failed (the caller says "could not load", never "none"). */
export async function loadDealSignedAgreements(admin: SupabaseClient, orgId: string, opportunityIds: string[]): Promise<SignedAgreementRow[] | null> {
  if (opportunityIds.length === 0) return []
  const { data, error } = await orgDb(admin, orgId)
    .from('order_form_contracts')
    .select(SIGNED_AGREEMENT_COLUMNS.join(', '))
    .in('opportunity_id', opportunityIds)
    .eq('status', 'completed')
    .order('created_at', { ascending: false })
    .limit(MAX)
  if (error) return null
  return (data ?? []) as unknown as SignedAgreementRow[]
}

/** Pre-CRM agreements uploaded on these deals (`files.tag = 'contract'`), newest first. Null when the read failed. */
export async function loadDealContractUploads(admin: SupabaseClient, orgId: string, opportunityIds: string[]): Promise<ContractUploadRow[] | null> {
  if (opportunityIds.length === 0) return []
  const { data, error } = await orgDb(admin, orgId)
    .from('files')
    .select('id, opportunity_id, file_name, storage_path, created_at')
    .in('opportunity_id', opportunityIds)
    .eq('tag', 'contract')
    .order('created_at', { ascending: false })
    .limit(MAX)
  if (error) return null
  return (data ?? []) as unknown as ContractUploadRow[]
}
