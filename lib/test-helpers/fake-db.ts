/**
 * A small in-memory stand-in for the Supabase client, enough for the payroll pipeline (select / insert / upsert / update /
 * delete with eq, neq, in, is, lt/lte/gt/gte, not, or (incl. one-element cs), order, limit, range, single, maybeSingle) plus `rpc`. Unknown
 * tables are empty. Every write is logged so a test can compare what two code paths wrote.
 */
import { fakeApplyJobPaymentToOpenInvoices, fakeCreateJobInvoiceChecked } from './fake-invoice-rpc'

type Row = Record<string, unknown>
export type WriteLog = Array<{ table: string; op: 'insert' | 'upsert' | 'update' | 'delete'; rows: Row[] }>

function jsonEq(cell: unknown, text: string): boolean {
  try {
    return JSON.stringify(cell) === JSON.stringify(JSON.parse(text))
  } catch {
    return false
  }
}

/**
 * The time clock's leases (payroll hours per person, labor cost per job / visit and week) answer "free" unless a test stubs
 * them: the writers treat anything but `true` as "someone else holds it" and wait, so the generic null answer would make
 * every suite that reaches the time feed wait ~6 s and fail. Tests about the waiting stub these names themselves.
 */
const FREE_LEASES: Record<string, (args: Record<string, unknown>, tables: Record<string, Row[]>) => unknown> = {
  // The one checked job-invoice writer (migration 202612230010), mirrored in JS so every suite that makes an invoice runs it.
  create_job_invoice_checked: fakeCreateJobInvoiceChecked,
  apply_job_payment_to_open_invoices: fakeApplyJobPaymentToOpenInvoices,
  time_feed_try_lock: () => true,
  time_feed_unlock: () => null,
  time_cost_try_lock: () => true,
  time_cost_unlock: () => null,
}

/** Views added by migrations not applied yet (unseeded = missing, like production before the migration). */
const PENDING_VIEWS: readonly string[] = ['rpt_signed_change_orders']

/**
 * `rpc` handlers for database functions a migration has not created yet: each answers as PostgREST does ("not in the
 * schema cache", PGRST202). An rpc with no handler answers `{ data: null, error: null }`, which code reads as a real answer.
 */
export function missingRpc(...names: string[]): Record<string, () => never> {
  return Object.fromEntries(names.map((fn) => [fn, () => { throw Object.assign(new Error(`Could not find the function public.${fn} in the schema cache`), { code: 'PGRST202' }) }]))
}

/** A column, or a json path (`totals->gutter`) as PostgREST filters it. */
function jsonAt(row: Row, column: string): unknown {
  return column.split(/->>?/).reduce<unknown>((v, key) => (v && typeof v === 'object' ? (v as Row)[key] : undefined), row)
}

export function createFakeDb(
  seed: Record<string, Row[]>,
  opts: {
    relations?: Record<string, Record<string, { table: string; fk: string; many?: boolean }>>
    rpc?: Record<string, (args: Record<string, unknown>, tables: Record<string, Row[]>) => unknown>
    /** Called for every rpc (handled or not) — lets a test log or inspect what SQL functions were asked to do. */
    onRpc?: (name: string, args: Record<string, unknown>) => void
    /** Called with the rows every select returned (before range/limit). */
    onSelect?: (table: string, rows: Row[]) => void
    /** Ids for inserted rows that bring none (default `gen-1`, `gen-2`…). Code that validates uuids needs real-looking ones. */
    idFactory?: () => string
    /** PostgREST's cap: no one response carries more rows than this, whatever `.limit()` or `.range()` asked. */
    maxRows?: number
    /** Unique keys besides `id` (e.g. { customer_messages: [['org_id', 'message_key']] }): an insert hitting one fails 23505, as in Postgres. */
    unique?: Record<string, Array<string[] | { name: string; cols: string[] }>>
  } = {}
) {
  const tables: Record<string, Row[]> = {}
  for (const [k, v] of Object.entries(seed)) tables[k] = v.map((r) => ({ ...r }))
  const writes: WriteLog = []
  let autoId = 1
  const newId = () => (opts.idFactory ? opts.idFactory() : `gen-${autoId++}`)
  const rel = opts.relations ?? {}

  // Commas inside (…) / {…} lists belong to the list, not the or(): protect them before splitting.
  const splitOr = (expr: string) => expr.replace(/[({][^)}]*[)}]/g, (list) => list.replace(/,/g, '|')).split(',')
  const matchOr = (row: Row, expr: string) =>
    splitOr(expr).some((part) => {
      const m = part.trim().match(/^([a-z_]+)\.(is|gte|lte|gt|lt|eq|neq|cs|in|ov)\.(.*)$/i)
      if (!m) return true
      const [, col, op, rawVal] = m
      const val = rawVal.replace(/^"|"$/g, '')
      const cell = row[col]
      // `col.in.(a|b)` / array overlap `col.ov.{a|b}` (the list separator inside or() is '|' here, see splitOr).
      if (op === 'in') return val.replace(/^\(|\)$/g, '').split('|').includes(String(cell))
      if (op === 'ov') return Array.isArray(cell) && val.replace(/^\{|\}$/g, '').split('|').some((x) => (cell as unknown[]).includes(x))
      // Array contains (`col.cs.{a}`), one element: the only shape the app uses inside or().
      if (op === 'cs') return Array.isArray(cell) && cell.includes(val.replace(/^\{|\}$/g, ''))
      if (op === 'is') return val === 'null' ? cell == null : cell === (val === 'true')
      return cmp(cell, op, val)
    })
  const cmp = (cell: unknown, op: string, val: unknown) => {
    if (cell == null) return false
    const a = cell as never
    const b = val as never
    switch (op) {
      case 'eq': return a === b
      case 'neq': return a !== b
      case 'gte': return a >= b
      case 'lte': return a <= b
      case 'gt': return a > b
      case 'lt': return a < b
    }
    return true
  }

  /** Request headers sent with `setHeader` (e.g. the owner-role guard's actor), in order. */
  const sentHeaders: Array<{ table: string; name: string; value: string }> = []

  // `see` limits which rows a client can read or change (e.g. an emulated row-level-security view, see `viewClient`).
  function builder(table: string, see?: (table: string, r: Row) => boolean) {
    // A view a pending migration adds answers "relation does not exist" (42P01) unless the test seeds it, as production does
    // before the migration; readers with a fallback then take it (e.g. the commission base reading job_change_orders).
    const pendingView = PENDING_VIEWS.includes(table) && !(table in tables)
    let rows = pendingView ? [] : (tables[table] ??= [])
    let filters: Array<(r: Row) => boolean> = see ? [(r) => see(table, r)] : []
    let op: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select'
    let payload: Row[] = []
    let patch: Row = {}
    let onConflict: string | null = null
    let ignoreDuplicates = false
    let orderBy: Array<{ col: string; asc: boolean }> = []
    let lim: number | null = null
    let range: [number, number] | null = null
    let single: 'one' | 'maybe' | null = null
    let selectCols = '*'
    let head = false
    let count = false
    /** `.eq('children.col', v)` on a child list limits the list (PostgREST without `!inner`), never the parent rows. */
    const childFilters: Array<{ name: string; col: string; v: unknown }> = []

    const embed = (r: Row): Row => {
      const out = { ...r }
      for (const m of Array.from(selectCols.matchAll(/([a-z_]+)(?:![a-z_]+)*\(([^)]*)\)/g))) {
        const name = m[1]
        const rl = rel[table]?.[name]
        // many: a child list (child[fk] = this row's id), e.g. job_invoices → job_invoice_items(*).
        if (rl) out[name] = rl.many ? (tables[rl.table] ?? []).filter((x) => x[rl.fk] === r.id && childFilters.every((f) => f.name !== name || x[f.col] === f.v)) : (tables[rl.table] ?? []).find((x) => x.id === r[rl.fk]) ?? null
      }
      // JSON path with an alias: `features:settings->features` (`->>` = text). Rows keep every column besides.
      // Only when the row has the source column (tests that seed the alias key itself keep it).
      for (const m of Array.from(selectCols.matchAll(/([a-z_]+)\s*:\s*([a-z_]+)((?:->>?[a-z_A-Z0-9]+)+)/g))) {
        if (!(m[2] in r)) continue
        let v: unknown = r[m[2]]
        for (const step of Array.from(m[3].matchAll(/->(>?)([a-z_A-Z0-9]+)/g))) {
          v = v && typeof v === 'object' ? (v as Row)[step[2]] : undefined
          if (step[1] && v != null) v = typeof v === 'string' ? v : JSON.stringify(v)
        }
        out[m[1]] = v ?? null
      }
      // Plain column alias: `id:contract_id` (rows keep every column besides; only when the row has the source column).
      for (const m of Array.from(selectCols.matchAll(/(?:^|,)\s*([a-z_]+)\s*:\s*([a-z_]+)\s*(?=,|$)/g))) {
        if (m[2] in r) out[m[1]] = r[m[2]]
      }
      return out
    }
    const embeddedValue = (r: Row, path: string): unknown => {
      const [name, col] = path.split('.')
      const rl = rel[table]?.[name]
      const parent = rl ? (tables[rl.table] ?? []).find((x) => x.id === r[rl.fk]) : undefined
      return parent?.[col]
    }
    const run = () => {
      // Read the table when the statement runs, not when it was built: a delete that ran in between is seen.
      rows = tables[table] ??= []
      if (pendingView && op === 'select') return { data: null, error: { message: `relation "public.${table}" does not exist`, code: '42P01' }, count: null }
      let data: Row[]
      if (op === 'insert') {
        // Postgres refuses an insert whose id already exists (duplicate key), it never overwrites.
        const dup = payload.find((p) => p.id != null && rows.some((r) => r.id === p.id))
        if (dup) return { data: null, error: { message: `duplicate key value violates unique constraint "${table}_pkey"`, code: '23505' }, count: null }
        const uniq = opts.unique?.[table] ?? []
        // A key with a NAME reports it in the message (as Postgres does); a null column never clashes (NULLs are distinct).
        let clashName: string | null = null
        const clash = payload.some((p, i) =>
          uniq.some((u) => {
            const cols = Array.isArray(u) ? u : u.cols
            const hit = [...rows, ...payload.slice(0, i)].some((r) => cols.every((c) => r[c] === p[c] && (Array.isArray(u) || p[c] != null)))
            if (hit) clashName = Array.isArray(u) ? null : u.name
            return hit
          })
        )
        if (clash) return { data: null, error: { message: clashName ? `duplicate key value violates unique constraint "${clashName}"` : `duplicate key value violates unique constraint on "${table}"`, code: '23505' }, count: null }
        data = payload.map((p) => ({ id: p.id ?? newId(), ...p }))
        rows.push(...data)
        writes.push({ table, op, rows: data })
      } else if (op === 'upsert') {
        const keys = (onConflict ?? 'id').split(',')
        const upserted: Array<Row | null> = payload.map((p) => {
          const hit = rows.find((r) => keys.every((k) => r[k] === p[k]))
          if (hit && ignoreDuplicates) return null
          if (hit) { Object.assign(hit, p); return hit }
          const n = { id: p.id ?? newId(), ...p }
          rows.push(n)
          return n
        })
        data = upserted.filter((d): d is Row => d != null)
        writes.push({ table, op, rows: data.map((d) => ({ ...d })) })
      } else if (op === 'update') {
        data = rows.filter((r) => filters.every((f) => f(r)))
        data.forEach((r) => Object.assign(r, patch))
        writes.push({ table, op, rows: data.map((d) => ({ ...d, ...patch })) })
        // Like Postgres `update … returning`: the caller gets a snapshot, not the live row (a later write must not change what it read).
        data = data.map((r) => ({ ...r }))
      } else if (op === 'delete') {
        data = rows.filter((r) => filters.every((f) => f(r)))
        tables[table] = rows = rows.filter((r) => !data.includes(r))
        writes.push({ table, op, rows: data })
      } else {
        data = rows.filter((r) => filters.every((f) => f(r)))
        for (const o of [...orderBy].reverse()) data = [...data].sort((a, b) => (String(a[o.col] ?? '') < String(b[o.col] ?? '') ? -1 : 1) * (o.asc ? 1 : -1))
        opts.onSelect?.(table, data)
      }
      const total = data.length
      if (range) data = data.slice(range[0], range[1] + 1)
      if (lim != null) data = data.slice(0, lim)
      if (op === 'select' && opts.maxRows != null) data = data.slice(0, opts.maxRows)
      const shaped = op === 'select' ? data.map(embed) : data
      if (single) return { data: shaped[0] ?? null, error: null, count: total }
      return { data: head ? null : shaped, error: null, count: count ? total : null }
    }
    const api: Record<string, unknown> = {
      select(cols = '*', o?: { count?: string; head?: boolean }) { if (op === 'select') selectCols = cols; head = !!o?.head; count = !!o?.count; return api },
      insert(p: Row | Row[]) { op = 'insert'; payload = Array.isArray(p) ? p : [p]; return api },
      // PostgREST request header (the owner-role guard's actor): recorded, no effect on the fake.
      setHeader(name: string, value: string) { sentHeaders.push({ table, name, value }); return api },
      upsert(p: Row | Row[], o?: { onConflict?: string; ignoreDuplicates?: boolean }) { op = 'upsert'; payload = Array.isArray(p) ? p : [p]; onConflict = o?.onConflict ?? null; ignoreDuplicates = !!o?.ignoreDuplicates; return api },
      update(p: Row) { op = 'update'; patch = p; return api },
      delete() { op = 'delete'; return api },
      // `rel.col` filters an embedded parent (e.g. `.eq('production_jobs.org_id', org)` with `production_jobs!inner(...)`).
      // A jsonb column compared with JSON text (`.eq('payments', '[...]')`) compares as JSON, like PostgREST.
      eq(c: string, v: unknown) { const [child, childCol] = c.split('.'); if (childCol && rel[table]?.[child]?.many) { childFilters.push({ name: child, col: childCol, v }); return api } filters.push((r) => { const cell = c.includes('.') ? embeddedValue(r, c) : r[c]; return cell !== null && typeof cell === 'object' && typeof v === 'string' ? jsonEq(cell, v) : cell === v }); return api },
      neq(c: string, v: unknown) { const [child, childCol] = c.split('.'); if (childCol && rel[table]?.[child]?.many) { childFilters.push({ name: child, col: childCol, v }); return api } filters.push((r) => r[c] !== v); return api },
      in(c: string, v: unknown[]) { const [col, key] = c.split('->>'); filters.push((r) => v.includes(key ? (r[col] as Row | null)?.[key] : r[c])); return api },
      is(c: string, v: unknown) { filters.push((r) => (v === null ? jsonAt(r, c) == null : jsonAt(r, c) === v)); return api },
      not(c: string, o: string, v: unknown) { filters.push((r) => (o === 'is' ? !(v === null ? jsonAt(r, c) == null : jsonAt(r, c) === v) : o === 'in' ? !String(v).replace(/[()]/g, '').split(',').includes(String(r[c])) : o === 'like' ? r[c] != null && !likeMatch(r[c], String(v), false) : true)); return api },
      // Postgres (I)LIKE: % = any run (newlines too), _ = one character.
      ilike(c: string, v: string) { filters.push((r) => likeMatch(r[c], v, true)); return api },
      like(c: string, v: string) { filters.push((r) => likeMatch(r[c], v, false)); return api },
      contains(c: string, v: unknown) { filters.push((r) => containsValue(r[c], v)); return api },
      overlaps(c: string, v: unknown[]) { filters.push((r) => Array.isArray(r[c]) && (r[c] as unknown[]).some((x) => v.includes(x))); return api },
      match(o: Row) { for (const [c, v] of Object.entries(o)) filters.push((r) => r[c] === v); return api },
      filter(c: string, o: string, v: unknown) {
        if (o === 'in') { const list = String(v).replace(/[()]/g, '').split(','); filters.push((r) => list.includes(String(r[c]))) }
        else if (o === 'is') filters.push((r) => (v === null || v === 'null' ? r[c] == null : String(r[c]) === String(v)))
        else filters.push((r) => cmp(r[c], o, v))
        return api
      },
      textSearch() { return api },
      returns() { return api },
      throwOnError() { return api },
      abortSignal() { return api },
      lt(c: string, v: unknown) { filters.push((r) => cmp(r[c], 'lt', v)); return api },
      lte(c: string, v: unknown) { filters.push((r) => cmp(r[c], 'lte', v)); return api },
      gt(c: string, v: unknown) { filters.push((r) => cmp(r[c], 'gt', v)); return api },
      gte(c: string, v: unknown) { filters.push((r) => cmp(r[c], 'gte', v)); return api },
      or(expr: string) { filters.push((r) => matchOr(r, expr)); return api },
      order(c: string, o?: { ascending?: boolean }) { orderBy.push({ col: c, asc: o?.ascending !== false }); return api },
      limit(n: number) { lim = n; return api },
      range(a: number, b: number) { range = [a, b]; return api },
      maybeSingle() { single = 'maybe'; return Promise.resolve(run()) },
      single() { single = 'one'; return Promise.resolve(run()) },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(run()).then(res, rej) },
    }
    return api
  }

  const callRpc = async (name: string, args: Record<string, unknown>) => {
    opts.onRpc?.(name, args ?? {})
    const fn = opts.rpc?.[name] ?? FREE_LEASES[name]
    if (!fn) return { data: null, error: null }
    // A handler that throws is a Postgres exception: everything it wrote is rolled back (one transaction).
    const before = JSON.parse(JSON.stringify(tables)) as Record<string, Row[]>
    try {
      return { data: fn(args, tables) ?? null, error: null }
    } catch (e) {
      for (const k of Object.keys(tables)) delete tables[k]
      Object.assign(tables, before)
      return { data: null, error: { message: (e as Error).message, code: (e as { code?: string }).code } }
    }
  }
  // `.rpc()` result: awaitable, and chainable the way supabase-js allows (`.rpc(...).single()` etc.).
  const rpcResult = (name: string, args: Record<string, unknown>) => {
    const p = callRpc(name, args)
    const chain: Record<string, unknown> = {
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => p.then(res, rej),
    }
    for (const m of ['select', 'eq', 'in', 'order', 'limit', 'range', 'returns', 'throwOnError', 'abortSignal']) chain[m] = () => chain
    chain.single = () => p
    chain.maybeSingle = () => p
    return chain
  }
  const makeClient = (see?: (table: string, r: Row) => boolean) => ({ from: (t: string) => builder(t, see), rpc: rpcResult })

  return {
    client: makeClient() as never,
    /** A client that can only read or change rows `see` allows (emulates row-level security for a user-token client). */
    viewClient: (see: (table: string, r: Row) => boolean) => makeClient(see) as never,
    tables,
    writes,
    sentHeaders,
  }
}

function likeMatch(cell: unknown, pattern: string, insensitive: boolean) {
  if (cell == null) return false
  // Postgres LIKE: % any run, _ one char, a backslash makes the next character literal.
  let src = ''
  const p = String(pattern)
  for (let i = 0; i < p.length; i++) {
    const c = p[i]
    if (c === '\\' && i + 1 < p.length) src += p[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    else if (c === '%') src += '.*'
    else if (c === '_') src += '.'
    else src += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  const re = new RegExp('^' + src + '$', insensitive ? 'is' : 's')
  return re.test(String(cell))
}

function containsValue(cell: unknown, v: unknown): boolean {
  if (cell == null) return false
  if (Array.isArray(v)) return Array.isArray(cell) && v.every((x) => (cell as unknown[]).includes(x))
  // A jsonb list asked with JSON text (`[{"field":"status"}]`): every asked object is inside some element.
  if (typeof v === 'string' && v.startsWith('[{') && Array.isArray(cell)) return (JSON.parse(v) as unknown[]).every((x) => (cell as unknown[]).some((c) => containsValue(c, x)))
  if (v && typeof v === 'object') return typeof cell === 'object' && Object.entries(v as Row).every(([k, x]) => containsValue((cell as Row)[k], x) || (cell as Row)[k] === x)
  return cell === v
}
