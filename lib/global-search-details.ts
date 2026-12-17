/**
 * Cmd-K: find customers, properties and jobs by their DETAILS — the company's own custom fields (Settings → Custom fields) and a
 * property's notes / gate notes. "sprinkler" finds the property whose "Irrigation" is "Sprinkler zones"; "gate code" finds every
 * property with a gate code; a Yes/No field matches on its LABEL when it is Yes ("sprinkler" → "Sprinkler system: Yes").
 *
 * One leg of runSearch (lib/global-search.ts), merged like search_work hits; each hit says why (`matched: Irrigation: Sprinkler zones`).
 * The page rule decides everything a hit may show — never more than the record's own page would:
 *   - only ACTIVE definitions (a turned-off field is not searchable) and only serviced (active) properties, like the page's default list;
 *   - field roles get only fields marked `visible_to_field` and never job fields (definitionsForViewer), and never gate / access notes;
 *   - a customer / property hit only when the viewer may open that customer (customer-access.ts: contact scope + category limit),
 *     a job hit only when they may read its fields (customFieldRecordAccess + the job category rule); rep-owned search groups keep
 *     search_work's owner rule (a project they own), pushed into the query;
 *   - every query is company-scoped (orgDb).
 * Cost: the database is only a PRE-filter (company-scoped, newest first, ≤ CANDIDATES rows per table, only tables that have something
 * that could match); the decision and the snippet are made here from the visible fields only, so a hidden value can never reach a
 * snippet. Access is checked AFTER the match, best first, until each kind has its hits (never a cap before the filter).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { categoryAllowed, customerCategoryMap, inScopeJobIds } from '@/lib/category-scope'
import { definitionsForViewer, displayFieldValue, isBlankValue, type CustomFieldDefinition, type CustomFieldEntity } from '@/lib/custom-fields'
import { loadCustomFieldDefinitions } from '@/lib/custom-fields-db'
import { customFieldRecordAccess } from '@/lib/custom-fields-access'
import { customerAccessFor, resolveCustomerAccess } from '@/lib/customer-file/customer-access'
import { formatPhonesInText } from '@/lib/format'
import type { SearchGroup, SearchHit, SearchKind } from '@/lib/global-search'
import { ilikeContains, postgrestQuoted } from '@/lib/postgrest-quote'
import { orgDb } from '@/lib/supabase/org-db'
import { isFieldRole, type ThreadViewer } from '@/lib/threads/visibility'

/** Rows read per table (newest first) before the match and the page rule are applied (the database only pre-filters). */
const CANDIDATES = 100
/** A rep's own customers are pushed into the query as an id list up to this many; past it they are checked after the match. */
const OWNED_IN_QUERY = 500
/** Customer-access checks run in batches of this many until each kind is filled. */
const ACCESS_BATCH = 10

export const PROPERTY_NOTES_LABEL = 'Property notes'
export const ACCESS_NOTES_LABEL = 'Gate / access notes'

/** Scores sit with search_work's: a value hit ranks with a line-item hit, a label-only hit just above a trade hit (0.55). */
const SCORE = { valueWord: 0.85, value: 0.8, notes: 0.75, label: 0.6 } as const

/** Deny-first: the thread rule's field role, or the wider field-role classification (field techs). Stricter than the page is safe. */
export function hidesFieldOnlyDetails(v: ThreadViewer): boolean {
  return isFieldRole(v) || v.fieldRoleLike === true
}

/** An answer that means "there isn't one" ("None", "No", "N/A", 0): it never matches on the field's label. */
export function isNoneAnswer(v: unknown): boolean {
  if (typeof v === 'number') return v === 0
  return typeof v === 'string' && /^\s*(no|none|n\/?a|not applicable|-|—)\s*$/i.test(v)
}

/** A stored value of a shape the validator writes (text, number, yes/no). Anything else (an object, a list) is ignored, never printed. */
const isStoredScalar = (v: unknown): v is string | number | boolean => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'

/** Text around the first match, ~70 characters, with … where it is cut (the same window as search_work's note snippet). */
export function snippetAround(text: string, t: string, width = 70): string {
  const s = text.replace(/\s+/g, ' ').trim()
  if (s.length <= width) return s
  const at = s.toLowerCase().indexOf(t)
  const start = at > 30 ? at - 30 : 0
  return `${start > 0 ? '…' : ''}${s.slice(start, start + width)}${s.length > start + width ? '…' : ''}`
}

const isWordMatch = (text: string, t: string) => new RegExp(`(^|[^a-z0-9])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(text)

export type DetailMatch = { why: string; score: number }

/**
 * Does one stored value match the search text? `t` is lower-case and trimmed. Pure.
 *  - value: the text as shown on the page (Yes/No never by value — "yes" would match every box ticked), plus a number's / date's
 *    stored form ("1250", "2026-05-01");
 *  - label: a Yes/No field that is Yes, or any other field with a real answer (not blank, not "None", not 0).
 */
export function matchFieldValue(def: Pick<CustomFieldDefinition, 'label' | 'field_type'>, value: unknown, t: string): DetailMatch | null {
  if (!isStoredScalar(value) || isBlankValue(value) || t.length < 3) return null
  const shown = displayFieldValue(def, value)
  if (def.field_type !== 'yes_no') {
    const hit = [shown, String(value)].find((f) => f.toLowerCase().includes(t))
    if (hit) return { why: `${def.label}: ${snippetAround(shown, t, 60)}`, score: isWordMatch(hit, t) ? SCORE.valueWord : SCORE.value }
  }
  if (def.label.toLowerCase().includes(t)) {
    if (def.field_type === 'yes_no' ? value !== true : isNoneAnswer(value)) return null
    return { why: `${def.label}: ${snippetAround(shown, t, 60)}`, score: SCORE.label }
  }
  return null
}

/** Best match across a record's VISIBLE fields (and, for a property, its notes). `defs` must already be the viewer's active fields. */
export function bestDetailMatch(
  values: Record<string, unknown> | null | undefined,
  defs: readonly Pick<CustomFieldDefinition, 'id' | 'label' | 'field_type'>[],
  t: string,
  notes?: { notes?: string | null; accessNotes?: string | null }
): DetailMatch | null {
  let best: DetailMatch | null = null
  const take = (m: DetailMatch | null) => {
    if (m && (!best || m.score > best.score)) best = m
  }
  for (const d of defs) take(matchFieldValue(d, values?.[d.id], t))
  if (notes?.notes && notes.notes.toLowerCase().includes(t)) take({ why: `${PROPERTY_NOTES_LABEL}: ${snippetAround(notes.notes, t)}`, score: SCORE.notes })
  if (notes?.accessNotes && notes.accessNotes.toLowerCase().includes(t)) take({ why: `${ACCESS_NOTES_LABEL}: ${snippetAround(notes.accessNotes, t)}`, score: SCORE.notes })
  return best
}

/**
 * Pre-filter for one table (null = nothing on this table could match, skip the read). Over-matching is fine: bestDetailMatch decides.
 * A dropdown is only read when one of its CURRENT choices or its label matches (a label match reads only its real choices, never
 * "None"); numbers and dates only when the text has a digit (their stored form).
 */
export function detailOrFilter(defs: readonly CustomFieldDefinition[], t: string, textColumns: readonly string[] = []): string | null {
  const like = ilikeContains(t)
  const parts: string[] = textColumns.map((c) => `${c}.ilike.${like}`)
  for (const d of defs) {
    const col = `custom_fields->>${d.id}`
    const labelHit = d.label.toLowerCase().includes(t)
    if (d.field_type === 'yes_no') {
      if (labelHit) parts.push(`${col}.eq.true`)
      continue
    }
    if (labelHit) {
      if (d.field_type === 'dropdown') {
        const real = d.options.filter((o) => !isNoneAnswer(o))
        parts.push(...real.map((o) => `${col}.eq.${postgrestQuoted(o)}`))
      } else parts.push(`${col}.not.is.null`)
      continue
    }
    if (d.field_type === 'text') parts.push(`${col}.ilike.${like}`)
    else if (d.field_type === 'dropdown' && d.options.some((o) => o.toLowerCase().includes(t))) parts.push(`${col}.ilike.${like}`)
    else if ((d.field_type === 'number' || d.field_type === 'date') && /\d/.test(t)) parts.push(`${col}.ilike.${ilikeContains(t.replace(/,/g, ''))}`)
  }
  return parts.length ? parts.join(',') : null
}

type Candidate = { kind: 'customer' | 'job'; id: string; customerId: string | null; title: string; subtitle: string; match: DetailMatch }

/** Owner for a kind: null when any group searches it company-wide, else the rep's own id; undefined = the kind is not searchable. */
function ownerFor(groups: SearchGroup[], kind: SearchKind): string | null | undefined {
  const gs = groups.filter((g) => g.kinds.includes(kind))
  if (!gs.length) return undefined
  return gs.some((g) => g.owner === null) ? null : gs[0].owner
}

/** True when the company has at least one active custom field (the route's switch for this leg on a company without keyword search). */
export async function orgHasActiveCustomFields(admin: SupabaseClient, orgId: string): Promise<boolean> {
  try {
    const { count, error } = await orgDb(admin, orgId).from('custom_field_definitions').select('id', { count: 'exact', head: true }).eq('active', true)
    return !error && (count ?? 0) > 0
  } catch {
    return false // no details leg: the company's search stays as it was
  }
}

/**
 * Customers the viewer may open, from candidates best first, until `want` are kept. Company-wide viewers: customer-access.ts's own
 * pure rule says they read every customer, so only the category limit is checked, in one batch. Everyone else: resolveCustomerAccess
 * per customer, in small parallel batches. Fail closed.
 */
async function allowedCustomers(admin: SupabaseClient, viewer: ThreadViewer, ids: string[], want: number): Promise<Set<string>> {
  const ok = new Set<string>()
  if (!ids.length) return ok
  if (customerAccessFor(viewer, false).read) {
    const scope = viewer.categoryScope
    if (!scope?.limited) return new Set(ids.slice(0, want))
    const cats = await customerCategoryMap(admin, viewer.orgId, ids)
    for (const id of ids) if (ok.size < want && cats.has(id) && categoryAllowed(scope, cats.get(id))) ok.add(id)
    return ok
  }
  for (let i = 0; i < ids.length && ok.size < want; i += ACCESS_BATCH) {
    const batch = ids.slice(i, i + ACCESS_BATCH)
    const reads = await Promise.all(batch.map((id) => resolveCustomerAccess(admin, viewer, id).then((a) => !!a?.read, () => false)))
    batch.forEach((id, k) => {
      if (reads[k] && ok.size < want) ok.add(id)
    })
  }
  return ok
}

/** Jobs the viewer may read the fields of: customFieldRecordAccess's job rule (who the viewer is, not which job), then the category rule. */
async function allowedJobs(admin: SupabaseClient, viewer: ThreadViewer, rows: Array<{ id: string; customerId: string | null }>, want: number): Promise<Set<string>> {
  if (!rows.length) return new Set()
  const read = await customFieldRecordAccess(admin, viewer, 'job', rows[0].id).then((a) => a.read, () => false)
  if (!read) return new Set()
  const scope = viewer.categoryScope
  const inScope = scope?.limited ? await inScopeJobIds(admin, viewer.orgId, scope, rows.map((r) => ({ id: r.id, customer_id: r.customerId }))) : null
  return new Set(rows.filter((r) => !inScope || inScope.has(r.id)).slice(0, want).map((r) => r.id))
}

type Json = Record<string, unknown> | null

export async function searchRecordDetails(admin: SupabaseClient, orgId: string, q: string, groups: SearchGroup[], viewer: ThreadViewer, perKind = 5): Promise<SearchHit[]> {
  const t = q.toLowerCase().replace(/\s+/g, ' ').trim()
  if (t.length < 3 || viewer.orgId !== orgId) return []
  const customerOwner = ownerFor(groups, 'customer')
  const jobOwner = ownerFor(groups, 'job')
  if (customerOwner === undefined && jobOwner === undefined) return []

  const hideField = hidesFieldOnlyDetails(viewer)
  const loaded = await loadCustomFieldDefinitions(admin, orgId)
  const visible = definitionsForViewer(loaded.definitions.filter((d) => d.active), hideField)
  const of = (e: CustomFieldEntity) => visible.filter((d) => d.entity === e)
  const db = orgDb(admin, orgId)

  // A rep's own customers (search_work's rule: a project they own), pushed into the reads when the list is short.
  let owned: Set<string> | null = null
  let ownedInQuery: string[] | null = null
  if (customerOwner) {
    const { data, error } = await db.from('projects').select('customer_id').eq('owner_user_id', customerOwner).not('customer_id', 'is', null)
    if (error) throw error
    owned = new Set(((data ?? []) as Array<{ customer_id: string }>).map((r) => r.customer_id))
    ownedInQuery = owned.size <= OWNED_IN_QUERY ? Array.from(owned) : null
  }
  const customersSearchable = customerOwner !== undefined && !(owned && owned.size === 0)

  const reads: Array<Promise<Candidate[]>> = []
  if (customersSearchable) {
    const propFilter = detailOrFilter(of('property'), t, hideField ? ['notes'] : ['notes', 'access_notes'])
    if (propFilter) {
      reads.push(
        (async () => {
          const cols = `id, customer_id, address_text, notes, custom_fields${hideField ? '' : ', access_notes'}`
          let qy = db.from('properties').select(cols).eq('active', true).or(propFilter)
          if (ownedInQuery) qy = qy.in('customer_id', ownedInQuery)
          const { data, error } = await qy.order('updated_at', { ascending: false }).limit(CANDIDATES)
          if (error) throw error
          const rows = (data ?? []) as Array<{ id: string; customer_id: string; address_text: string | null; notes: string | null; access_notes?: string | null; custom_fields: Json }>
          const matched = rows.flatMap((p) => {
            const m = bestDetailMatch(p.custom_fields, of('property'), t, { notes: p.notes, accessNotes: hideField ? null : p.access_notes })
            return m ? [{ p, m }] : []
          })
          if (!matched.length) return []
          const ids = Array.from(new Set(matched.map((x) => x.p.customer_id)))
          const { data: cs, error: ce } = await db.from('customers').select('id, name').in('id', ids)
          if (ce) throw ce
          const names = new Map(((cs ?? []) as Array<{ id: string; name: string | null }>).map((c) => [c.id, c.name ?? 'Customer']))
          return matched
            .filter((x) => names.has(x.p.customer_id))
            .map((x) => ({ kind: 'customer' as const, id: x.p.customer_id, customerId: x.p.customer_id, title: names.get(x.p.customer_id) as string, subtitle: x.p.address_text ?? '', match: x.m }))
        })()
      )
    }
    const custFilter = detailOrFilter(of('customer'), t)
    if (custFilter) {
      reads.push(
        (async () => {
          let qy = db.from('customers').select('id, name, address_text, phone, custom_fields').or(custFilter)
          if (ownedInQuery) qy = qy.in('id', ownedInQuery)
          const { data, error } = await qy.order('updated_at', { ascending: false }).limit(CANDIDATES)
          if (error) throw error
          return ((data ?? []) as Array<{ id: string; name: string | null; address_text: string | null; phone: string | null; custom_fields: Json }>).flatMap((c) => {
            const m = bestDetailMatch(c.custom_fields, of('customer'), t)
            return m ? [{ kind: 'customer' as const, id: c.id, customerId: c.id, title: c.name ?? 'Customer', subtitle: formatPhonesInText([c.address_text, c.phone].filter(Boolean).join(' · ')), match: m }] : []
          })
        })()
      )
    }
  }
  if (jobOwner !== undefined) {
    const jobFilter = detailOrFilter(of('job'), t)
    if (jobFilter) {
      reads.push(
        (async () => {
          let qy = db.from('production_jobs').select('id, customer_id, job_number, address_text, status, custom_fields').neq('status', 'cancelled').or(jobFilter)
          if (jobOwner) qy = qy.eq('salesperson_id', jobOwner)
          const { data, error } = await qy.order('updated_at', { ascending: false }).limit(CANDIDATES)
          if (error) throw error
          return ((data ?? []) as Array<{ id: string; customer_id: string | null; job_number: string | null; address_text: string | null; status: string | null; custom_fields: Json }>).flatMap((j) => {
            const m = bestDetailMatch(j.custom_fields, of('job'), t)
            return m ? [{ kind: 'job' as const, id: j.id, customerId: j.customer_id, title: `Job ${j.job_number ?? ''}`.trim(), subtitle: [j.address_text, j.status].filter(Boolean).join(' · '), match: m }] : []
          })
        })()
      )
    }
  }
  if (!reads.length) return []

  // Best match per record (a customer found through two properties shows the better one), best first.
  const best = new Map<string, Candidate>()
  for (const c of (await Promise.all(reads)).flat()) {
    if (c.kind === 'customer' && owned && !owned.has(c.id)) continue
    const key = `${c.kind}:${c.id}`
    const had = best.get(key)
    if (!had || c.match.score > had.match.score) best.set(key, c)
  }
  const list = Array.from(best.values()).sort((a, b) => b.match.score - a.match.score || a.title.localeCompare(b.title))
  const customers = list.filter((c) => c.kind === 'customer')
  const jobs = list.filter((c) => c.kind === 'job')

  // The page rule AFTER the match, best first, until each kind has perKind hits.
  const [okCustomers, okJobs] = await Promise.all([
    allowedCustomers(admin, viewer, customers.map((c) => c.id), perKind),
    allowedJobs(admin, viewer, jobs.map((j) => ({ id: j.id, customerId: j.customerId })), perKind),
  ])
  return [...customers.filter((c) => okCustomers.has(c.id)), ...jobs.filter((j) => okJobs.has(j.id))].map((c) => ({
    kind: c.kind,
    id: c.id,
    title: c.title,
    subtitle: c.subtitle,
    score: c.match.score,
    matched: c.match.why,
  }))
}
