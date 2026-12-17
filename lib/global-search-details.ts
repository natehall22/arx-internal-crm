/**
 * Cmd-K: find customers, properties and jobs by their DETAILS — the company's own custom fields (Settings → Custom fields) and a
 * property's notes / gate notes. "sprinkler" finds the property whose "Irrigation" is "Sprinkler zones"; "gate code" finds every
 * property with a gate code; a Yes/No field matches on its LABEL when it is Yes ("sprinkler" → "Sprinkler system: Yes").
 *
 * One leg of runSearch (lib/global-search.ts), merged like search_work hits; each hit says why (`matched: Irrigation: Sprinkler zones`).
 * The page rule decides everything a hit may show — never more than the record's own page would:
 *   - only ACTIVE definitions (a turned-off field is not searchable);
 *   - field roles get only fields marked `visible_to_field` and never job fields (definitionsForViewer), and never gate / access notes;
 *   - a customer / property hit only when the viewer may open that customer (resolveCustomerAccess: contact scope + category limit),
 *     a job hit only when they may read its fields (customFieldRecordAccess); rep-owned search groups keep search_work's owner rule;
 *   - every query is company-scoped (orgDb).
 * Cost: the database is only a PRE-filter (company-scoped, ≤ CANDIDATES rows per table, only tables that have something that could
 * match); the decision and the snippet are made here from the visible fields only, so a hidden value can never reach a snippet.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { definitionsForViewer, displayFieldValue, isBlankValue, type CustomFieldDefinition, type CustomFieldEntity } from '@/lib/custom-fields'
import { loadCustomFieldDefinitions } from '@/lib/custom-fields-db'
import { customFieldRecordAccess } from '@/lib/custom-fields-access'
import { resolveCustomerAccess } from '@/lib/customer-file/customer-access'
import { formatPhonesInText } from '@/lib/format'
import type { SearchGroup, SearchHit, SearchKind } from '@/lib/global-search'
import { orgDb } from '@/lib/supabase/org-db'
import { isFieldRole, type ThreadViewer } from '@/lib/threads/visibility'

/** Rows read per table before the page rule is applied (the database only pre-filters). */
const CANDIDATES = 40

export const PROPERTY_NOTES_LABEL = 'Property notes'
export const ACCESS_NOTES_LABEL = 'Gate / access notes'

/** Scores sit with search_work's: a value hit ranks with a line-item hit, a label-only hit just above a trade hit (0.55). */
const SCORE = { valueWord: 0.85, value: 0.8, notes: 0.75, label: 0.6 } as const

/** Deny-first: the thread rule's field role, or the wider field-role classification (field techs). Stricter than the page is safe. */
export function hidesFieldOnlyDetails(v: ThreadViewer): boolean {
  return isFieldRole(v) || v.fieldRoleLike === true
}

/** A dropdown / text answer that means "there isn't one" ("None", "No", "N/A"): it never matches on the field's label. */
export function isNoneAnswer(v: unknown): boolean {
  return typeof v === 'string' && /^\s*(no|none|n\/?a|not applicable|-|—)\s*$/i.test(v)
}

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
 *  - value: the text as shown on the page (Yes/No never by value — "yes" would match every box ticked), plus a number's / date's raw form;
 *  - label: a Yes/No field that is Yes, or any other field with a real answer (not blank, not "None").
 */
export function matchFieldValue(def: Pick<CustomFieldDefinition, 'label' | 'field_type'>, value: unknown, t: string): DetailMatch | null {
  if (isBlankValue(value) || t.length < 3) return null
  const shown = displayFieldValue(def, value)
  if (def.field_type !== 'yes_no') {
    const forms = [shown, String(value)]
    const hit = forms.find((f) => f.toLowerCase().includes(t))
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

/** PostgREST `or()` value, quoted so commas / brackets in the search text stay literal. */
const quoted = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

/**
 * Pre-filter for one table (null = nothing on this table could match, skip the read). Over-matching is fine (`%` / `_` typed by the
 * person act as wildcards here): bestDetailMatch decides. A dropdown is only read when one of its choices or its label matches.
 */
export function detailOrFilter(defs: readonly CustomFieldDefinition[], t: string, textColumns: readonly string[] = []): string | null {
  const like = quoted(`*${t}*`)
  const hasDigit = /\d/.test(t)
  const parts: string[] = textColumns.map((c) => `${c}.ilike.${like}`)
  for (const d of defs) {
    const col = `custom_fields->>${d.id}`
    const labelHit = d.label.toLowerCase().includes(t)
    if (d.field_type === 'yes_no') {
      if (labelHit) parts.push(`${col}.eq.true`)
      continue
    }
    if (labelHit) {
      parts.push(`${col}.not.is.null`)
      continue
    }
    if (d.field_type === 'text') parts.push(`${col}.ilike.${like}`)
    else if (d.field_type === 'dropdown' && d.options.some((o) => o.toLowerCase().includes(t))) parts.push(`${col}.ilike.${like}`)
    else if ((d.field_type === 'number' || d.field_type === 'date') && hasDigit) parts.push(`${col}.ilike.${quoted(`*${t.replace(/,/g, '')}*`)}`)
  }
  return parts.length ? parts.join(',') : null
}

type Candidate = { kind: 'customer' | 'job'; id: string; title: string; subtitle: string; match: DetailMatch; recordEntity: CustomFieldEntity }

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

  const reads: Array<Promise<Candidate[]>> = []
  if (customerOwner !== undefined) {
    const propFilter = detailOrFilter(of('property'), t, hideField ? ['notes'] : ['notes', 'access_notes'])
    if (propFilter) {
      reads.push(
        (async () => {
          const cols = `id, customer_id, address_text, notes, custom_fields${hideField ? '' : ', access_notes'}`
          const { data, error } = await db.from('properties').select(cols).or(propFilter).limit(CANDIDATES)
          if (error) throw error
          const rows = (data ?? []) as Array<{ id: string; customer_id: string; address_text: string | null; notes: string | null; access_notes?: string | null; custom_fields: Record<string, unknown> | null }>
          const matched = rows
            .map((p) => ({ p, m: bestDetailMatch(p.custom_fields, of('property'), t, { notes: p.notes, accessNotes: hideField ? null : p.access_notes }) }))
            .filter((x): x is { p: (typeof rows)[number]; m: DetailMatch } => !!x.m)
          if (!matched.length) return []
          const ids = Array.from(new Set(matched.map((x) => x.p.customer_id)))
          const { data: cs, error: ce } = await db.from('customers').select('id, name').in('id', ids)
          if (ce) throw ce
          const names = new Map(((cs ?? []) as Array<{ id: string; name: string | null }>).map((c) => [c.id, c.name ?? 'Customer']))
          return matched
            .filter((x) => names.has(x.p.customer_id))
            .map((x) => ({ kind: 'customer' as const, id: x.p.customer_id, title: names.get(x.p.customer_id) as string, subtitle: x.p.address_text ?? '', match: x.m, recordEntity: 'property' as const }))
        })()
      )
    }
    const custFilter = detailOrFilter(of('customer'), t)
    if (custFilter) {
      reads.push(
        (async () => {
          const { data, error } = await db.from('customers').select('id, name, address_text, phone, custom_fields').or(custFilter).limit(CANDIDATES)
          if (error) throw error
          return ((data ?? []) as Array<{ id: string; name: string | null; address_text: string | null; phone: string | null; custom_fields: Record<string, unknown> | null }>).flatMap((c) => {
            const m = bestDetailMatch(c.custom_fields, of('customer'), t)
            return m ? [{ kind: 'customer' as const, id: c.id, title: c.name ?? 'Customer', subtitle: formatPhonesInText([c.address_text, c.phone].filter(Boolean).join(' · ')), match: m, recordEntity: 'customer' as const }] : []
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
          let qy = db.from('production_jobs').select('id, job_number, address_text, status, custom_fields').neq('status', 'cancelled').or(jobFilter)
          if (jobOwner) qy = qy.eq('salesperson_id', jobOwner)
          const { data, error } = await qy.limit(CANDIDATES)
          if (error) throw error
          return ((data ?? []) as Array<{ id: string; job_number: string | null; address_text: string | null; status: string | null; custom_fields: Record<string, unknown> | null }>).flatMap((j) => {
            const m = bestDetailMatch(j.custom_fields, of('job'), t)
            return m ? [{ kind: 'job' as const, id: j.id, title: `Job ${j.job_number ?? ''}`.trim(), subtitle: [j.address_text, j.status].filter(Boolean).join(' · '), match: m, recordEntity: 'job' as const }] : []
          })
        })()
      )
    }
  }
  if (!reads.length) return []

  // Best match per record (a customer found through two properties shows the better one).
  const best = new Map<string, Candidate>()
  for (const c of (await Promise.all(reads)).flat()) {
    const key = `${c.kind}:${c.id}`
    const had = best.get(key)
    if (!had || c.match.score > had.match.score) best.set(key, c)
  }
  let list = Array.from(best.values()).sort((a, b) => b.match.score - a.match.score || a.title.localeCompare(b.title))

  // A rep's own customers: search_work's rule (a project they own).
  if (customerOwner) {
    const custIds = list.filter((c) => c.kind === 'customer').map((c) => c.id)
    if (custIds.length) {
      const { data, error } = await db.from('projects').select('customer_id').eq('owner_user_id', customerOwner).in('customer_id', custIds)
      if (error) throw error
      const own = new Set(((data ?? []) as Array<{ customer_id: string | null }>).map((r) => r.customer_id))
      list = list.filter((c) => c.kind !== 'customer' || own.has(c.id))
    }
  }

  // The page rule, per record, best first, until each kind has perKind hits. Fail closed: a failed check drops the hit.
  const out: SearchHit[] = []
  for (const kind of ['customer', 'job'] as const) {
    const pool = list.filter((c) => c.kind === kind).slice(0, perKind * 3)
    const allowed = await Promise.all(
      pool.map(async (c) => {
        try {
          if (kind === 'customer') return !!(await resolveCustomerAccess(admin, viewer, c.id))?.read
          return (await customFieldRecordAccess(admin, viewer, 'job', c.id)).read
        } catch {
          return false
        }
      })
    )
    pool
      .filter((_, i) => allowed[i])
      .slice(0, perKind)
      .forEach((c) => out.push({ kind: c.kind, id: c.id, title: c.title, subtitle: c.subtitle, score: c.match.score, matched: c.match.why }))
  }
  return out
}
