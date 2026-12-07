/**
 * Fix links: where a "Needs you" button (and any other "go fix this" link) lands. Pure, client-safe.
 *
 * The old job page (`/ops/jobs/<id>`) redirects on the server to the Customer File (`/c/<customer>/d/<deal>/job`), and a
 * server redirect cannot see the `#hash`, so a hash link lost its section. The target therefore travels as a query
 * (`?at=<anchor>&field=<field>`); the redirects copy it, the Customer File opens the right part and `FixTargetArrival`
 * scrolls to the anchor, highlights it and focuses `[data-fix-field="<field>"]`.
 *
 * ONE builder for every such link: never hand-build `/ops/jobs/<id>#…`. Anchors are validated against the lists the pages
 * really have (job: lib/job-tabs.ts; sales: below), so a made-up value in the URL is ignored.
 */
import { JOB_ANCHOR_TABS, JOB_TOP_ANCHORS, jobTabForAnchor, type JobTab } from '@/lib/job-tabs'

export type FixTarget = { anchor: string; field?: string }
export type FixKind = 'job' | 'sales'

/** Blocks on the deal's Sales section (OpportunityView) a link may point at. */
export const SALES_ANCHORS: ReadonlyArray<string> = ['proposals-section', 'inspection-section', 'contract-section', 'close-section']

const FIELD_RE = /^[a-z][a-z-]{0,30}$/

export function isFixAnchor(kind: FixKind, anchor: string): boolean {
  if (kind === 'sales') return SALES_ANCHORS.includes(anchor)
  return Object.prototype.hasOwnProperty.call(JOB_ANCHOR_TABS, anchor) || JOB_TOP_ANCHORS.includes(anchor)
}

/** `?at=…&field=…` (empty string for no target). Only call with a target built from the lists above. */
export function fixTargetQuery(t: FixTarget | null | undefined): string {
  if (!t?.anchor) return ''
  const q = new URLSearchParams({ at: t.anchor })
  if (t.field) q.set('field', t.field)
  return `?${q.toString()}`
}

/** The old job page URL carrying a target. The server redirect to the Customer File copies the target across. */
export function jobFixHref(jobId: string, t?: FixTarget | null): string {
  return `/ops/jobs/${jobId}${fixTargetQuery(t)}`
}

/** The old deal page URL carrying a target (redirects to the Customer File's Sales section with it). */
export function opportunityFixHref(opportunityId: string, t?: FixTarget | null): string {
  return `/opportunities/${opportunityId}${fixTargetQuery(t)}`
}

type Param = string | string[] | null | undefined
const first = (v: Param): string => (Array.isArray(v) ? v[0] ?? '' : v ?? '')

/** The target in a page's search params, or null when absent / not an anchor that page has. */
export function parseFixTarget(kind: FixKind, at: Param, field?: Param): FixTarget | null {
  const anchor = first(at).trim()
  if (!anchor || !isFixAnchor(kind, anchor)) return null
  const f = first(field).trim()
  return FIELD_RE.test(f) ? { anchor, field: f } : { anchor }
}

/** Which fix kind a Customer File section URL carries (only job and sales have anchors). */
export function fixKindForSection(section: string | null | undefined): FixKind | null {
  return section === 'job' ? 'job' : section === 'sales' ? 'sales' : null
}

/** The job part (tab) a job target sits in, so the page opens it on first paint; null for a header anchor or none. */
export function jobTabForTarget(t: FixTarget | null | undefined): JobTab | null {
  return t ? jobTabForAnchor(`#${t.anchor}`) : null
}
