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
  return path.startsWith(root) && path.length > root.length
}

/** `pathInOrg` that throws: for code that must stop rather than branch. */
export function assertPathInOrg(path: unknown, orgId: string, opts: { prefix?: string } = {}): string {
  if (!pathInOrg(path, orgId, opts)) throw new Error('Storage path is outside this company')
  return path
}
