import type { SupabaseClient } from '@supabase/supabase-js'

import { DEFAULT_AGREEMENT_NAME } from '@/lib/contracts/terms'
import { isMissingTable } from '@/lib/supabase/errors'

/**
 * The name each installation agreement went out under, by contract id (batch read, for staff lists, job links and change
 * orders). A rename in Settings never relabels a document already sent or signed:
 *  - an online quote approval: `quote_approvals.snapshot.agreementName` (written at approval when the company has its own name);
 *  - any other agreement: the title its signing envelope froze.
 * Neither stored = sent under the default name. THROWS when a read fails (a stored document must never guess its name); screens
 * use `agreementNamesForScreen`.
 */
export async function agreementNamesFor(admin: SupabaseClient, orgId: string, contractIds: ReadonlyArray<string | null | undefined>): Promise<Map<string, string>> {
  const ids = Array.from(new Set(contractIds.filter((x): x is string => !!x)))
  const names = new Map(ids.map((id) => [id, DEFAULT_AGREEMENT_NAME]))
  if (ids.length === 0) return names
  const [envelopes, approvals] = await Promise.all([
    admin.from('signing_envelopes').select('doc_id, documents').eq('org_id', orgId).eq('doc_kind', 'contract').in('doc_id', ids),
    admin.from('quote_approvals').select('contract_id, snapshot').eq('org_id', orgId).in('contract_id', ids),
  ])
  for (const { error } of [envelopes, approvals]) if (error && !isMissingTable(error)) throw new Error(`agreement names: ${error.message}`)
  for (const e of (envelopes.data ?? []) as Array<{ doc_id: string; documents: Array<{ role?: string; title?: string }> | null }>) {
    const title = (e.documents ?? []).find((d) => d?.role === 'agreement')?.title?.trim()
    if (title) names.set(e.doc_id, title)
  }
  for (const a of (approvals.data ?? []) as Array<{ contract_id: string; snapshot: { agreementName?: string } | null }>) {
    names.set(a.contract_id, a.snapshot?.agreementName || DEFAULT_AGREEMENT_NAME)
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
