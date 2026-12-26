import type { SupabaseClient } from '@supabase/supabase-js'

import { APPROVED_QUOTE_NAME, DEFAULT_AGREEMENT_NAME, isUploadedContract, UPLOADED_CONTRACT_NAME } from '@/lib/contracts/terms'
import { isMissingTable } from '@/lib/supabase/errors'

/**
 * The name each installation agreement went out under, by contract id (batch read, for staff lists, job links and change
 * orders): the title its signing envelope froze, so a rename in Settings never relabels a document already sent or signed.
 * None stored = sent under the default name. The row an online quote approval makes is an approved quote, never an agreement. THROWS when a read fails (a stored document must never guess its name); screens
 * use `agreementNamesForScreen`.
 */
export async function agreementNamesFor(admin: SupabaseClient, orgId: string, contractIds: ReadonlyArray<string | null | undefined>): Promise<Map<string, string>> {
  const ids = Array.from(new Set(contractIds.filter((x): x is string => !!x)))
  const names = new Map(ids.map((id) => [id, DEFAULT_AGREEMENT_NAME]))
  if (ids.length === 0) return names
  const [envelopes, contracts] = await Promise.all([
    admin.from('signing_envelopes').select('doc_id, documents').eq('org_id', orgId).eq('doc_kind', 'contract').in('doc_id', ids),
    admin.from('order_form_contracts').select('id, quote_approval_id, signing_steps').eq('org_id', orgId).in('id', ids),
  ])
  for (const { error } of [envelopes, contracts]) if (error && !isMissingTable(error)) throw new Error(`agreement names: ${error.message}`)
  for (const e of (envelopes.data ?? []) as Array<{ doc_id: string; documents: Array<{ role?: string; title?: string }> | null }>) {
    const title = (e.documents ?? []).find((d) => d?.role === 'agreement')?.title?.trim()
    if (title) names.set(e.doc_id, title)
  }
  for (const c of (contracts.data ?? []) as Array<{ id: string; quote_approval_id: string | null; signing_steps?: unknown }>) {
    if (c.quote_approval_id) names.set(c.id, APPROVED_QUOTE_NAME)
    else if (isUploadedContract(c)) names.set(c.id, UPLOADED_CONTRACT_NAME)
  }
  return names
}

/** For staff screens: a failed read is logged and says just "Agreement" (never a name it might not carry). */
export async function agreementNamesForScreen(admin: SupabaseClient, orgId: string, contractIds: readonly string[]): Promise<Map<string, string>> {
  try {
    return await agreementNamesFor(admin, orgId, contractIds)
  } catch (e) {
    console.error(e instanceof Error ? e.message : e)
    return new Map(contractIds.map((id) => [id, 'Agreement']))
  }
}

/** The same rows with `agreement_name` (what `ContractListItem` shows). */
export async function withAgreementNames<T extends { id: string }>(admin: SupabaseClient, orgId: string, rows: readonly T[] | null | undefined): Promise<Array<T & { agreement_name: string }>> {
  const names = await agreementNamesForScreen(admin, orgId, (rows ?? []).map((r) => r.id))
  return (rows ?? []).map((r) => ({ ...r, agreement_name: names.get(r.id) ?? DEFAULT_AGREEMENT_NAME }))
}
