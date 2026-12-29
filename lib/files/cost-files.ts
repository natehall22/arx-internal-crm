/**
 * Supplier cost files (receipts and bills attached to a job cost line): which stored files they are. Pure, client-safe.
 * WHO may open or add one is `maySeeCostFiles` / `mayAttachCostFiles` (lib/cost-file-access.ts). Every reader of `documents` that is
 * not limited to other categories asks both (docs/rules/access-and-permissions.md, "Supplier cost files").
 */
export const COST_FILE_CATEGORY = 'cost_attachment'

/** The folder part of `buildCostAttachmentStoragePath`. A stored path never changes, so a changed label does not free the file. */
const COST_FOLDER = '/costs/'

export function isCostFile(doc: { category?: string | null; storage_path?: string | null }): boolean {
  return doc.category === COST_FILE_CATEGORY || (doc.storage_path ?? '').includes(COST_FOLDER)
}

/** The same rule on a `documents` query: leave the cost files out (in the query, so a row limit counts only what is shown). */
export function withoutCostFiles<Q>(query: Q): Q {
  const q = query as { neq: (c: string, v: string) => { not: (c: string, op: string, v: string) => unknown } }
  return q.neq('category', COST_FILE_CATEGORY).not('storage_path', 'like', `%${COST_FOLDER}%`) as Q
}
