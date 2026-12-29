import { isSafeFilesPath } from '@/lib/files/files-object'

/**
 * THE check before signing (or removing) a stored object path with the service client, which skips storage policies.
 * A path read from a row is only as trustworthy as that row: an update policy can let a member point `storage_path`
 * at another company's object. So a path is used only when it sits inside this company's own folder.
 *
 * Refuses: not a string, empty, a leading '/', a '..' / '.' / empty segment, backslashes, control characters, '%', '?',
 * '#' (`isSafeFilesPath`), and anything not under `<prefix><orgId>/` with something after it. `prefix` is '' for
 * `project-files` / `files` (`<org>/jobs/...`) and 'orgs/' for the legacy `job-files` bucket.
 */
export function pathInOrg(path: unknown, orgId: string, opts: { prefix?: string } = {}): path is string {
  if (typeof path !== 'string' || typeof orgId !== 'string' || !orgId.trim()) return false
  if (!isSafeFilesPath(path)) return false
  const root = `${opts.prefix ?? ''}${orgId}/`
  if (!path.startsWith(root) || path.length <= root.length) return false
  // Trade partner papers (a W-9 carries a tax id) open only through lib/trade-papers-db.ts `paperUrl`, whatever row names them.
  return !path.slice(root.length).toLowerCase().startsWith(TRADE_PAPERS_FOLDER)
}

/** `<org>/trade-partners/…`: refused by `pathInOrg`, so no photo, document or report row can be pointed at one. */
export const TRADE_PAPERS_FOLDER = 'trade-partners/'
export const tradePapersFolder = (orgId: string, subId: string) => `${orgId}/${TRADE_PAPERS_FOLDER}${subId}/papers`

/** For `paperUrl` alone: is this one of THIS crew's papers? */
export function isTradePaperPath(path: unknown, orgId: string, subId: string): path is string {
  return !!orgId && !!subId && isSafeFilesPath(path as string) && (path as string).startsWith(`${tradePapersFolder(orgId, subId)}/`)
}

/** `pathInOrg` that throws: for code that must stop rather than branch. */
export function assertPathInOrg(path: unknown, orgId: string, opts: { prefix?: string } = {}): string {
  if (!pathInOrg(path, orgId, opts)) throw new Error('Storage path is outside this company')
  return path
}
