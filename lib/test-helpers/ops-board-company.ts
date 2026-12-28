/** Two small companies with every kind of job the Jobs page tells apart, and an in-memory database that behaves like the API: filters,
 * `or` with id lists, embeds, sorting, ranges and the 1,000-row stop. Shared by the Jobs loader tests. */
type Row = Record<string, any>
export type Tables = Record<string, Row[]>

export const ORGS = { roofing: 'aaaaaaaa-0000-4000-8000-000000000001', grounds: 'bbbbbbbb-0000-4000-8000-000000000001' } as Record<string, string>
const uid = (org: string, kind: string, i: number) => `${org.slice(0, 4)}${kind.padEnd(4, '0').slice(0, 4)}-0000-4000-8000-${String(i).padStart(12, '0')}`
const hexKind: Record<string, string> = { user: '0a01', cust: '0a02', deal: '0a03', lead: '0a04', proj: '0a05', job: '0a06', quote: '0a07', prop: '0a08', sub: '0a09', misc: '0a0a' }
const id = (org: string, kind: keyof typeof hexKind, i: number) => uid(org, hexKind[kind], i)

const person = (role: string, i: number, extra: Row = {}) => (org: string): Row => ({ id: id(org, 'user', i), org_id: org, role, full_name: `Person ${i}`, active: true, is_super_admin: false, custom_role_id: null, category_limit: null, ...extra })
export const PEOPLE: Record<string, (org: string) => Row> = {
  owner: person('admin', 1, { is_super_admin: true }),
  office: person('operations', 2),
  'office, money off': person('operations', 3),
  'office, one category': person('operations', 4, { category_limit: ['mowing', '__none'] }),
  'closer, own records': person('sales_rep', 5),
  'setter with a job-board grant': person('setter', 6),
  'field tech': person('field_tech', 7),
}

const STATUSES = ['sold', 'materials', 'scheduled', 'in_progress', 'on_hold', 'complete', 'collected', 'cancelled']
const d = (offset: number) => new Date(Date.UTC(2026, 11, 28 + offset, 15)).toISOString()
const ymd = (offset: number) => d(offset).slice(0, 10)

function company(org: string, roofing: boolean): Tables {
  const n = 48
  const all = Array.from({ length: n }, (_, i) => i)
  const mk = <T,>(f: (i: number) => T | null): T[] => all.map(f).filter((x): x is T => x !== null)
  const J = (i: number) => id(org, 'job', i)
  const st = (i: number) => STATUSES[i % STATUSES.length]
  const U = (i: number) => id(org, 'user', i)
  const grant = (user: number, name: string) => ({ user_id: U(user), permission: { name } })
  const misc = (i: number) => id(org, 'misc', i)
  return {
    orgs: [{ id: org, name: roofing ? 'Roof Co' : 'Grounds Co', timezone: 'America/New_York', address: '1 Main St, Concord, NC 28027', plan_entitlements: null, settings: { ...(roofing ? {} : { profile: { id: 'lawn_landscape' } }), features: { servicePlans: !roofing, materialOrdering: true }, job_catch_up_enabled: roofing, job_catch_up_stuck_days: 5 } }],
    users: [...Object.values(PEOPLE).map((p) => p(org)), person('sales_rep', 8)(org)],
    user_permissions: [grant(5, 'jobs:view'), grant(6, 'jobs:view'), grant(6, 'jobs:financials:view'), grant(7, 'jobs:view')],
    permission_denials: [{ user_id: U(3), permission_name: 'money:record' }],
    customers: mk((i) => ({ id: id(org, 'cust', i), org_id: org, name: `Customer ${i}`, phone: '7045550100', category: i % 5 === 0 ? 'mowing' : i % 5 === 1 ? null : 'residential' })),
    leads: mk((i) => ({ id: id(org, 'lead', i), org_id: org, homeowner_name: `Homeowner ${i}`, phone: '7045550101', closer_user_id: i % 11 === 0 ? U(5) : null })),
    opportunities: mk((i) => ({ id: id(org, 'deal', i), org_id: org, owner_user_id: i % 7 === 0 ? U(5) : U(8), setter_user_id: U(6), assigned_user_id: null, is_self_generated: false, lead_id: id(org, 'lead', i), created_at: d(-20 - i * 4) })),
    scheduled_appointments: [{ id: misc(900), org_id: org, opportunity_id: id(org, 'deal', 9), closer_user_id: U(5), canvasser_user_id: null, status: 'scheduled', scheduled_for: d(-4), duration_minutes: 60, appointment_type: 'inspection', lead_id: null, address_text: '9 Oak St', outcome_not_recorded_at: null }],
    projects: mk((i) => ({ id: id(org, 'proj', i), org_id: org, opportunity_id: i % 13 === 12 ? null : id(org, 'deal', i), customer_id: i % 9 === 8 ? null : id(org, 'cust', i), lead_id: id(org, 'lead', i), owner_user_id: i % 10 === 3 ? U(5) : null, scope_of_work: i % 4 === 0 ? 'Replace gutters and downspouts' : 'Full replacement', product_summary: 'Shingle', ops_notes: null, sold_roof_squares: i % 6 === 0 ? 21 : null, permits_status: null, install_date: null, project_review: null })),
    production_jobs: mk((i) => ({
      id: J(i), org_id: org, project_id: i % 12 === 11 ? null : id(org, 'proj', i), customer_id: i % 9 === 8 ? null : id(org, 'cust', i),
      accepted_proposal_id: i % 3 === 0 ? id(org, 'quote', i) : null, linked_proposal_id: i % 8 === 1 ? id(org, 'quote', i) : null,
      job_number: `26-${String(i).padStart(4, '0')}`, status: st(i), job_type: ['roofing', 'gutters', 'mixed', 'siding'][i % 4], address_text: `${i} Oak St`, lat: i % 5 ? 35.4 + i / 1000 : null, lng: i % 5 ? -80.6 - i / 1000 : null,
      property_id: !roofing && i % 4 === 1 ? id(org, 'prop', i % 3) : null, sale_amount: i % 10 === 9 ? null : 9000 + i, allow_close_with_balance: i % 16 === 5, close_balance_by: i % 16 === 5 ? U(1) : null, close_balance_at: null,
      sale_date: ymd(-20 - i), salesperson_id: i % 6 === 2 ? U(5) : U(8), materials_status: i % 5 === 0 ? 'ordered' : 'not_ordered', materials_ordered_at: null,
      scheduled_date: i % 8 < 2 ? null : ymd((i % 15) - 7), scheduled_time_start: null, estimated_duration_hours: 8, assigned_crew_id: null, assigned_sub_id: i % 2 ? id(org, 'sub', 1) : null,
      permit_status: 'none', started_at: null, completed_at: ['complete', 'collected'].includes(st(i)) ? d(-i) : null, dealer_fee_amount: i % 7 === 0 ? 450 : 0, priority: 'normal',
      cancelled_at: st(i) === 'cancelled' ? d(-i) : null, cancellation_reason: null, cancellation_notes: null, created_at: d(-30 - (i % 9)), updated_at: d(-2),
      // Columns the board reads on their own (never in the list's own select).
      payroll_sent_at: i % 8 === 6 ? d(-3) : null, owner_user_id: i % 4 === 0 ? U(2) : null, category: i % 7 === 3 ? 'mowing' : null, billing_mode: !roofing && i % 6 === 5 ? 'time_materials' : 'fixed', payroll_settled_externally_at: null,
    })),
    sub_contractors: [{ id: id(org, 'sub', 1), org_id: org, company_name: 'Crew One' }],
    crews: [],
    work_orders: mk((i) => (i % 3 === 2 ? null : { id: misc(i), org_id: org, job_id: J(i), work_order_type: 'install', trade: i % 6 === 0 ? 'gutters' : 'roofing', status: i % 9 === 0 ? 'cancelled' : i % 8 > 4 ? 'completed' : 'scheduled', scheduled_date: ymd((i % 15) - 7), install_days: 1, created_at: d(-9), updated_at: d(-4), completed_at: null, assigned_sub_id: id(org, 'sub', 1) })),
    order_form_contracts: mk((i) => (i % 4 === 3 ? null : { id: misc(100 + i), org_id: org, status: i % 11 === 10 ? 'voided' : 'completed', agreement_type: 'installation', proposal_id: i % 2 ? null : id(org, 'quote', i), opportunity_id: id(org, 'deal', i), project_cost: 9000 + i, signing_steps: null, scope_gutters: i % 5 === 0, scope_siding: i % 7 === 0, scope_other: null, scope_of_work: null, additional_products: null, created_at: d(-20) })),
    proposals: mk((i) => (i % 10 === 7 ? null : { id: id(org, 'quote', i), org_id: org, project_id: id(org, 'proj', i % 40), accepted_at: i % 9 === 4 ? null : d(-25 - i), sold_squares: i % 3 === 0 ? 24 + i : null, measured_squares: i % 6 === 0 ? 20 + i : null, sold_waste_percent: null, tax_amount: 0 })),
    proposal_line_items: all.flatMap((i) => [
      { id: misc(1000 + i * 2), org_id: org, proposal_id: id(org, 'quote', i), category: 'Roofing', name: 'Shingles installed', description: `${18 + i} sq + 12% waste = ${20 + i} sq`, unit: 'square', quantity: 20 + i, is_adder: false, sort_order: 0, pricebook_item_id: i % 5 === 2 ? misc(800) : null },
      { id: misc(1001 + i * 2), org_id: org, proposal_id: id(org, 'quote', i), category: 'Add-ons', name: i % 4 === 1 ? 'Siding repair' : 'Decking', description: null, unit: 'sheet', quantity: 3, is_adder: true, sort_order: 1, pricebook_item_id: null },
    ]),
    pricebook_items: [{ id: misc(800), org_id: org, needs_ordering: true }],
    roof_measurements: mk((i) => (i % 3 === 0 ? { id: misc(300 + i), org_id: org, project_id: i % 2 ? id(org, 'proj', i) : null, opportunity_id: id(org, 'deal', i), total_squares: 17.123 + i, updated_at: d(-i) } : null)),
    job_payments: all.flatMap((i) => (i % 8 < 5 ? [] : [{ id: misc(400 + i), job_id: J(i), amount_cents: 450000, funding_status: 'funded', paid_at: d(-i), created_at: d(-i) }, { id: misc(500 + i), job_id: J(i), amount_cents: 450000 + i * 100, funding_status: i % 3 ? 'funded' : 'pending', paid_at: d(-i - 1), created_at: d(-i - 1) }])),
    job_invoices: mk((i) => (i % 2 ? { id: misc(600 + i), org_id: org, job_id: J(i), status: ['sent', 'draft', 'paid', 'void'][(i >> 1) % 4], total_cents: 107000, tax_cents: i % 3 ? 7000 : 0 } : null)),
    properties: [0, 1, 2].map((i) => ({ id: id(org, 'prop', i), org_id: org, community: i === 2 ? null : 'Oak Ridge', lot: String(i), customer_id: null })),
    lot_work_lines: mk((i) => (i % 8 === 1 ? { id: misc(700 + i), org_id: org, job_id: J(i), invoice_id: i % 16 === 1 ? misc(600 + i) : null, item_id: misc(800), removed_at: null, auto_kind: null } : null)),
    time_entries: mk((i) => (i % 12 === 5 ? { id: misc(850 + i), org_id: org, production_job_id: J(i), started_at: d(-3), kind: 'work', removed_at: null } : null)),
    // Pay plans: person 8 has one that starts late (sold jobs before it wait), person 5 has none, person 2 had one that ended.
    user_comp_plans: [{ id: misc(3000), org_id: org, user_id: U(8), effective_from: ymd(-40), effective_to: null, comp_plans: { id: misc(3100) } }, { id: misc(3001), org_id: org, user_id: U(2), effective_from: ymd(-400), effective_to: ymd(-10), comp_plans: { id: misc(3100) } }],
    comp_plans: [{ id: misc(3100), org_id: org, name: 'Reps', is_active: true, base_percentage: 10, applicable_roles: ['sales_rep'], plan_purpose: null, is_manager_plan: false, plan_type: 'percentage' }],
    org_default_comp_plans: [],
    payroll_job_snapshots: mk((i) => (i % 8 === 6 ? { id: misc(3200 + i), org_id: org, job_id: J(i) } : null)),
    deal_commission_roles: mk((i) => (i % 9 === 0 ? { id: misc(3300 + i), org_id: org, job_id: J(i), user_id: U(8), role: 'closer', override_amount: i % 2 ? 500 : null, override_percent: null } : null)),
    billed_time_days: [{ id: misc(899), org_id: org, production_job_id: J(5), work_date: ymd(-3), status: 'approved' }],
    job_cost_lines: all.flatMap((i) => (i % 3 ? [{ id: misc(2000 + i), org_id: org, job_id: J(i), description: 'Materials', amount: 1000 + i, cost_type: 'material', status: 'active', approved: true, source: 'manual', deleted_at: null, created_at: d(-i), updated_at: d(-i) }] : [])),
    job_change_orders: mk((i) => (i % 9 === 2 ? { id: misc(2100 + i), org_id: org, job_id: J(i), status: 'completed', original_amount: 9000, updated_total: 9500, is_commissionable: true, co_number: 1, customer_signed_at: d(-6), signed_at: null, created_at: d(-6) } : null)),
    supplier_orders: mk((i) => (i % 10 === 4 ? { id: misc(2200 + i), org_id: org, job_id: J(i), status: 'sent', kind: i % 20 === 4 ? 'general' : 'materials', vendor_id: null, last_sent_at: d(-5), received_at: null, created_at: d(-5) } : null)),
    photos: mk((i) => (i % 6 === 1 ? { id: misc(2300 + i), org_id: org, job_id: J(i), work_order_id: misc(i), photo_tag: 'final_front', deleted_at: null, created_at: d(-1) } : null)),
    activities: mk((i) => (i % 3 ? null : { id: misc(2400 + i), org_id: org, opportunity_id: id(org, 'deal', i), user_id: U(8), type: 'note', body: i % 2 ? 'Gate code on file' : 'Price is $9,000', created_at: d(-2), audience: 'company', restricted_pricing: false, origin: null, deleted_at: null })),
  }
}

export function boardTables(): Tables {
  const a = company(ORGS.roofing, true)
  const b = company(ORGS.grounds, false)
  return Object.fromEntries(Object.keys(a).map((t) => [t, [...a[t], ...b[t]]]))
}

const FK: Record<string, string> = { customers: 'customer_id', projects: 'project_id', crews: 'assigned_crew_id', sub_contractors: 'assigned_sub_id', users: 'salesperson_id', leads: 'lead_id' }
const split = (s: string) => {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of s) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && !depth) { out.push(cur.trim()); cur = '' } else cur += ch
  }
  return [...out, cur.trim()].filter(Boolean)
}
const byKeys = (orders: Array<[string, boolean, boolean]>) => (a: Row, b: Row) => {
  for (const [c, asc, nullsFirst] of orders) {
    const x = a[c] ?? null
    const y = b[c] ?? null
    if (x === y) continue
    if (x === null) return nullsFirst ? -1 : 1
    if (y === null) return nullsFirst ? 1 : -1
    return (x < y ? -1 : 1) * (asc ? 1 : -1)
  }
  return 0
}

/** Reads only: any write throws. `log` gets every request (table, longest id list) for tests that count them. */
export function fakeDb(tables: () => Tables, log?: (table: string, longestList: number) => void): any {
  const pick = (row: Row | undefined, sel: string): Row | null => {
    if (!row) return null
    const out: Row = {}
    for (const p of split(sel)) {
      const embed = p.match(/^(?:(\w+):)?(\w+)(?:!(\w+))?\s*\(([\s\S]*)\)$/)
      if (embed) {
        const [, alias, table, hint, cols] = embed
        const key = alias || table
        if (row[key] !== undefined) { out[key] = row[key]; continue }
        const fk = hint?.includes('assigned_sub') ? 'assigned_sub_id' : table === 'users' && 'user_id' in row ? 'user_id' : FK[table]
        out[key] = pick((tables()[table] ?? []).find((r) => r.id === row[fk]), cols)
      } else if (p === '*') Object.assign(out, row)
      else {
        const [a, c] = p.includes(':') ? p.split(':') : [p, p]
        out[a] = c.includes('->') ? c.split(/->>?/).reduce((o: any, k) => o?.[k], row) ?? null : row[c] ?? null
      }
    }
    return out
  }
  const from = (table: string) => {
    const tests: Array<(r: Row) => boolean> = []
    const orders: Array<[string, boolean, boolean]> = []
    let sel = '*'
    let range: [number, number] | null = null
    let limit = Infinity
    let one = false
    let head = false
    let longest = 0
    const q: any = {}
    const add = (f: (r: Row) => boolean) => { tests.push(f); return q }
    q.select = (s = '*', o?: { head?: boolean }) => { sel = s; head = !!o?.head; return q }
    q.eq = (c: string, v: unknown) => add((r) => (r[c] ?? null) === v)
    q.neq = (c: string, v: unknown) => add((r) => r[c] != null && r[c] !== v)
    q.is = (c: string, v: unknown) => add((r) => (r[c] ?? null) === v)
    q.not = (c: string, op: string, v: unknown) => { if (op !== 'is') throw new Error(`not ${op}`); return add((r) => (r[c] ?? null) !== v) }
    q.in = (c: string, v: unknown[]) => { longest = Math.max(longest, v.length); const s = new Set(v); return add((r) => s.has(r[c])) }
    q.gt = (c: string, v: any) => add((r) => r[c] != null && r[c] > v)
    q.gte = (c: string, v: any) => add((r) => r[c] != null && r[c] >= v)
    q.lt = (c: string, v: any) => add((r) => r[c] != null && r[c] < v)
    q.lte = (c: string, v: any) => add((r) => r[c] != null && r[c] <= v)
    q.or = (e: string) => {
      const parts = split(e).map((x): ((r: Row) => boolean) => {
        const m = x.match(/^(\w+)\.(in|is|gte)\.(.*)$/)
        if (!m) throw new Error(`or: ${x}`)
        const [, c, op, v] = m
        if (op === 'is') return (r) => (r[c] ?? null) === null
        if (op === 'gte') return (r) => r[c] != null && r[c] >= v
        const list = new Set(v.slice(1, -1).split(','))
        longest = Math.max(longest, list.size)
        return (r) => list.has(r[c])
      })
      return add((r) => parts.some((t) => t(r)))
    }
    q.order = (c: string, o?: { ascending?: boolean; nullsFirst?: boolean }) => { const asc = o?.ascending !== false; orders.push([c, asc, o?.nullsFirst ?? !asc]); return q }
    q.limit = (n: number) => { limit = n; return q }
    q.range = (a: number, b: number) => { range = [a, b]; return q }
    q.single = q.maybeSingle = () => { one = true; return q }
    q.insert = q.update = q.upsert = q.delete = () => { throw new Error(`the Jobs page wrote to ${table}`) }
    q.then = (ok: (r: unknown) => unknown, bad?: (e: unknown) => unknown) => {
      log?.(table, longest)
      return Promise.resolve().then(() => {
        let rows = (tables()[table] ?? []).filter((r) => tests.every((t) => t(r)))
        const count = rows.length
        if (orders.length) rows = rows.slice().sort(byKeys(orders))
        if (range) rows = rows.slice(range[0], range[1] + 1)
        const data = rows.slice(0, Math.min(limit, 1000)).map((r) => pick(r, sel))
        return { data: head ? null : one ? data[0] ?? null : data, error: null, count }
      }).then(ok, bad)
    }
    return q
  }
  return { from, rpc: () => ({ then: (ok: (r: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok) }) }
}
