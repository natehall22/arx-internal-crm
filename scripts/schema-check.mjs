#!/usr/bin/env node
// Schema check: every column and embed the code asks the database for must exist in production.
// supabase-js answers a bad name with { error } and no rows, so one typo silently empties a screen; tests that mock the
// table cannot see it. Compared against scripts/schema-check/snapshot.json (refresh: scripts/schema-check/refresh.mjs).
//
//   node scripts/schema-check.mjs              check app/, components/, lib/, hooks/ (run by jest: __tests__/schema-check.test.ts)
//   node scripts/schema-check.mjs a.ts b.ts    check only these files
//   node scripts/schema-check.mjs --skipped    also print what could not be read statically
//
// Checked: .from(table).select(list) (embeds included: the relationship must exist and be unambiguous) and the column named
// by a filter or order on the same query. There is NO baseline: a name that is not there is a bug.
// A column that only a not-yet-applied migration adds (the code must fall back without it) goes in PENDING with a reason,
// or put `// schema-check-ok: <why>` on the line above the name's statement.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { join, dirname, resolve, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ts = createRequire(import.meta.url)('typescript')
const S = JSON.parse(readFileSync(join(ROOT, 'scripts/schema-check/snapshot.json'), 'utf8'))
/** 'table' or 'table.column' → why it is allowed to be missing from the snapshot. */
const PENDING = {
  hq_accounts: 'migration 202612300900 (HQ) waits for the owner; lib/hq/store.ts answers "not set up yet" without it',
  hq_notes: 'migration 202612300900 (HQ) waits for the owner; lib/hq/store.ts answers "not set up yet" without it',
  hq_people_requests: 'migration 202612300900 (HQ) waits for the owner; lib/hq/store.ts answers "not set up yet" without it',
  job_funding_payers: 'live (migration 202612290100); only here until snapshot.json is refreshed',
  job_funding_lines: 'live (migration 202612290100); only here until snapshot.json is refreshed',
  'job_invoices.funding_line_id': 'live (migration 202612290100); only here until snapshot.json is refreshed',
  'job_change_orders.funding_payer_id': 'live (migration 202612290110); only here until snapshot.json is refreshed',
  'job_change_orders.added_days': 'live (migration 202612290110); only here until snapshot.json is refreshed',
  'job_change_orders.days_applied_at': 'live (migration 202612290110); only here until snapshot.json is refreshed',
  job_permits: 'live (migration 202612290200); only here until snapshot.json is refreshed',
  job_permit_inspections: 'live (migration 202612290200); only here until snapshot.json is refreshed',
  vendor_bill_payments: 'live (migration 202612290310); only here until snapshot.json is refreshed',
  'purchase_order_bills.due_date': 'live (migration 202612290310); only here until snapshot.json is refreshed',
  'purchase_order_bills.ok_to_pay_at': 'live (migration 202612290310); only here until snapshot.json is refreshed',
  'purchase_order_bills.ok_to_pay_by': 'live (migration 202612290310); only here until snapshot.json is refreshed',
  'purchase_order_bills.held_amount': 'live (migration 202612290310); only here until snapshot.json is refreshed',
  'purchase_order_bills.cost_code': 'live (migration 202612290310); only here until snapshot.json is refreshed',
  'purchase_order_bills.waits_on_line_id': 'live (migration 202612290310); only here until snapshot.json is refreshed',
  'purchase_order_bills.waiver_document_id': 'live (migration 202612290310); only here until snapshot.json is refreshed',
  'purchase_order_bills.version': 'live (migration 202612290310); only here until snapshot.json is refreshed',
  'purchase_order_bills.tied_cost': 'live (migration 202612290520); only here until snapshot.json is refreshed',
  'purchase_order_bills.entered_as': 'live (migration 202612290520); only here until snapshot.json is refreshed',
  'vendors.bill_due_days': 'live (migration 202612290520); only here until snapshot.json is refreshed',
  'vendors.bill_due_day': 'live (migration 202612290520); only here until snapshot.json is refreshed',
  sub_contractor_papers: 'live (migration 202612290300); only here until snapshot.json is refreshed',
  'sub_contractors.workers_comp_expiry': 'live (migration 202612290300); only here until snapshot.json is refreshed',
  'sub_contractors.license_expiry': 'live (migration 202612290300); only here until snapshot.json is refreshed',
  user_mfa_backup_codes: 'migration 202612220600 (two-step) is waiting for the owner; lib/mfa-server.ts handles the missing table',
  time_tap_holds: 'migration 202612220400 is waiting for the owner; lib/time-tracking-db.ts falls back without it',
  sisu_prize_costs: 'migration 202612230100 (prize store) is waiting for the owner; lib/sisu-store-db.ts hides dollars without it',
  'sisu_points_ledger.work_day': 'migration 202612300100 (points for work) is waiting for the owner; lib/sisu-work-points-db.ts workPointsReady reads it as not ready',
  'users.sisu_photo_path': 'migration 202612311100 (Sisu photos) is waiting for the owner; lib/entity-photo.ts shows no photo and answers 503 on upload without it',
  'sisu_store_items.photo_path': 'migration 202612311100 is waiting for the owner; lib/sisu-store-db.ts loadItems re-reads without it',
  schedule_notices: 'migration 202612230200 is waiting for the owner; lib/schedule-notices.ts answers not ready and writers use the old invite emails',
  schedule_sends: 'migration 202612230200 is waiting for the owner; recordSend logs and carries on without it',
  solar_candidate_answers: 'migration 202612260100 is waiting for the owner; the solar routes fall back to the shared candidate row (isMissingTable)',
  schedule_calendar_pending: 'migration 202612230200 is waiting for the owner; only used once schedule_notices exists (lib/schedule-calendar-batch.ts)',
  lead_turned_away: 'live (migration 202612300300); only here until snapshot.json is refreshed',
  lead_source_old_links: 'live (migration 202612300300); only here until snapshot.json is refreshed',
  user_paid_as: 'migration 202612300200 (Paid as) is waiting for the owner; lib/paid-as-db.ts loadPaidAs answers not ready without it',
  user_w9: 'migration 202612300200 is waiting for the owner; only read once user_paid_as is there (lib/pay-year.ts, loadPersonPaidAs)',
  rpt_signed_change_orders: 'migration 202612220700 (Sold includes change orders) is waiting for the owner; lib/job-commission-base.ts falls back to job_change_orders',
  'rpt_sales.is_change_order': 'migration 202612220700 is waiting for the owner; lib/reporting/catalog.ts marks the column pendingMigration and the runner re-reads without it',
}

const columns = new Map(Object.entries(S.tables).map(([t, c]) => [t, new Set(c)]))
const views = new Set(S.views)
const computed = new Set(S.computed.map((c) => `${c.table}.${c.name}`))
const FILTERS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'is', 'like', 'ilike', 'contains', 'containedBy', 'overlaps', 'not', 'filter', 'order'])

// ---- files and constants ----------------------------------------------------------------------------------------------
const sources = new Map()
function source(file) {
  if (!sources.has(file)) sources.set(file, ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS))
  return sources.get(file)
}

function modulePath(from, spec) {
  const base = spec.startsWith('@/') ? join(ROOT, spec.slice(2)) : spec.startsWith('.') ? resolve(dirname(from), spec) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), base].find((p) => existsSync(p) && statSync(p).isFile()) ?? null
}

function declared(statements, name) {
  for (const st of statements) {
    if (ts.isFunctionDeclaration(st) && st.name?.text === name) return st
    if (!ts.isVariableStatement(st)) continue
    for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === name) return d.initializer ?? null
  }
  return undefined
}

/** The expression a name stands for, looked up through enclosing scopes, then imports / re-exports. */
function lookup(name, at, seen = new Set()) {
  for (let scope = at; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some((p) => ts.isIdentifier(p.name) && p.name.text === name)) return null
    const statements = ts.isSourceFile(scope) || ts.isBlock(scope) || ts.isModuleBlock(scope) || ts.isCaseClause(scope) ? scope.statements : null
    if (!statements) continue
    const hit = declared(statements, name)
    if (hit !== undefined) return hit
  }
  return imported(at.getSourceFile(), name, seen)
}

function imported(file, name, seen) {
  const key = `${file.fileName}#${name}`
  if (seen.has(key)) return null
  seen.add(key)
  const follow = (spec, as) => {
    const path = modulePath(file.fileName, spec)
    if (!path) return null
    const sf = source(path)
    const hit = declared(sf.statements, as)
    return hit !== undefined ? hit : imported(sf, as, seen)
  }
  for (const st of file.statements) {
    if (ts.isImportDeclaration(st)) {
      for (const el of st.importClause?.namedBindings?.elements ?? []) if (el.name.text === name) return follow(st.moduleSpecifier.text, (el.propertyName ?? el.name).text)
    } else if (ts.isExportDeclaration(st) && st.moduleSpecifier) {
      if (!st.exportClause) {
        const hit = follow(st.moduleSpecifier.text, name)
        if (hit) return hit
      } else for (const el of st.exportClause.elements ?? []) if (el.name.text === name) return follow(st.moduleSpecifier.text, (el.propertyName ?? el.name).text)
    }
  }
  return null
}

/** Every string an expression can be, or null when it cannot be known without running the code. */
function strings(node, depth = 0) {
  if (!node || depth > 12) return null
  const go = (n) => strings(n, depth + 1)
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text]
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression?.(node)) return go(node.expression)
  if (ts.isIdentifier(node)) return go(lookup(node.text, node))
  const cross = (a, b) => (a && b && a.length * b.length <= 16 ? a.flatMap((x) => b.map((y) => x + y)) : null)
  // An unreadable `${…}` that ends a list item (`is_super_admin${await limitCol()}, …`) is an optional extra column:
  // the rest of the list is still checked.
  if (ts.isTemplateExpression(node))
    return node.templateSpans.reduce((acc, s) => cross(cross(acc, go(s.expression) ?? (/^\s*([,)]|$)/.test(s.literal.text) ? [''] : null)), [s.literal.text]), [node.head.text])
  // a helper that just returns its list: `.select(boardSelect())`
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
    const fn = lookup(node.expression.text, node)
    if (!fn || !ts.isFunctionLike(fn) || !fn.body) return null
    if (!ts.isBlock(fn.body)) return go(fn.body)
    const returns = fn.body.statements.filter(ts.isReturnStatement)
    return returns.length === 1 ? go(returns[0].expression) : null
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return cross(go(node.left), go(node.right))
  if (ts.isConditionalExpression(node)) {
    const a = go(node.whenTrue)
    const b = go(node.whenFalse)
    return a && b ? [...a, ...b] : null
  }
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'join') {
    let list = node.expression.expression
    if (ts.isIdentifier(list)) list = lookup(list.text, list)
    while (list && ts.isAsExpression(list)) list = list.expression
    if (!list || !ts.isArrayLiteralExpression(list)) return null
    const sep = node.arguments[0] ? go(node.arguments[0])?.[0] : ','
    return list.elements.reduce((acc, el, i) => cross(acc, cross([i ? sep : ''], go(el))), [''])
  }
  return null
}

// ---- which table a chain reads ----------------------------------------------------------------------------------------
/** Walks a query chain back to its .from(x). `b.select()` follows the variable b to where it was built. */
function tablesOf(node, depth = 0) {
  while (node && depth < 8) {
    if (ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) node = node.expression
    else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const name = node.expression.name.text
      if (name === 'rpc') return null
      if (name === 'from') {
        const on = node.expression.expression.getText()
        if (/storage|^Array$|^Buffer$/i.test(on) || /\.schema\(/.test(on)) return null
        return strings(node.arguments[0])
      }
      node = node.expression.expression
    } else if (ts.isPropertyAccessExpression(node)) node = node.expression
    else if (ts.isIdentifier(node)) {
      node = lookup(node.text, node)
      depth++
    } else return null
  }
  return null
}

// ---- the select grammar -----------------------------------------------------------------------------------------------
function items(list) {
  const out = []
  let depth = 0
  let cur = ''
  for (const ch of list) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  out.push(cur)
  return out.map((s) => s.trim()).filter(Boolean)
}

function relationships(parent, name) {
  const fks = S.fks
  const found = new Map()
  const add = (target, key, hints) => found.set(`${target}|${key}`, { target, key, hints })
  if (columns.has(name)) {
    for (const f of fks) if ((f.table === parent && f.ref === name) || (f.table === name && f.ref === parent)) add(name, f.name, [f.name, ...f.columns])
    // many-to-many: a junction whose two foreign keys are both part of its primary key
    const inPk = (f) => f.columns.every((c) => S.pks[f.table]?.includes(c))
    for (const a of fks)
      if (a.ref === parent && inPk(a))
        for (const b of fks) if (b !== a && b.table === a.table && b.ref === name && a.table !== name && a.table !== parent && inPk(b)) add(name, a.table, [a.table, a.name, b.name])
  }
  for (const f of fks) {
    if (f.table === parent && f.columns.length === 1 && f.columns[0] === name) add(f.ref, f.name, [f.name])
    if (f.name === name && (f.table === parent || f.ref === parent)) add(f.table === parent ? f.ref : f.table, f.name, [f.name])
  }
  return [...found.values()]
}

function checkSelect(table, list, problems, unchecked) {
  for (const item of items(list)) {
    const open = item.indexOf('(')
    const head = (open === -1 ? item : item.slice(0, open)).replace(/^\.\.\./, '').trim()
    // `alias:name` (a `::cast` is not an alias)
    const named = head.replace(/::\w+/g, '').split(':').pop().trim()
    if (open !== -1 && !/\.(sum|avg|min|max|count)$/.test(named) && named !== 'count') {
      const [name, ...mods] = named.split('!').map((s) => s.trim())
      const hint = mods.find((m) => m !== 'inner' && m !== 'left')
      const inner = item.slice(open + 1, item.lastIndexOf(')'))
      if (computed.has(`${table}.${name}`)) continue
      const all = relationships(table, name)
      const rels = hint ? all.filter((r) => r.hints.includes(hint)) : all
      const targets = new Set(rels.map((r) => r.target))
      if (rels.length === 1 || (table === name && rels.length > 0)) checkSelect(rels[0].target, inner, problems, unchecked)
      else if (rels.length === 0 && (views.has(table) || views.has(name))) unchecked.push(`view embed ${table} -> ${head}`)
      else if (rels.length === 0) problems.push(`${table}: no relationship for embed "${head}"`)
      else problems.push(`${table}: embed "${head}" is ambiguous (${rels.map((r) => r.key).join(', ')})${targets.size > 1 ? '' : ' - name the key with !'}`)
      continue
    }
    const column = named.split('->')[0].split('.')[0].trim()
    if (column === '*' || column === 'count' || computed.has(`${table}.${column}`)) continue
    if (!columns.get(table).has(column) && !PENDING[`${table}.${column}`]) problems.push(`${table}.${column} does not exist`)
  }
}

// ---- walk -------------------------------------------------------------------------------------------------------------
export function check(files) {
  const problems = []
  const unchecked = []
  let selects = 0
  for (const file of files) {
    const sf = source(file)
    const lines = sf.text.split('\n')
    const visit = (node) => {
      ts.forEachChild(node, visit)
      if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return
      const method = node.expression.name.text
      if (method !== 'select' && !FILTERS.has(method)) return
      const tables = tablesOf(node.expression.expression)
      const line = sf.getLineAndCharacterOfPosition(node.expression.name.getStart()).line
      const where = `${relative(ROOT, file)}:${line + 1}`
      if (!tables) {
        // `.select(...)` also exists on DOM inputs; only a list-like argument is worth mentioning.
        if (method === 'select' && node.arguments[0]) unchecked.push(`${where} table not readable`)
        return
      }
      const found = []
      for (const table of tables) {
        if (!columns.has(table)) {
          if (!PENDING[table]) found.push(`table "${table}" does not exist`)
          continue
        }
        if (method === 'select') {
          const lists = node.arguments[0] ? strings(node.arguments[0]) : ['*']
          if (!lists) unchecked.push(`${where} column list not readable`)
          else {
            selects++
            for (const list of lists) checkSelect(table, list, found, unchecked)
          }
        } else {
          // `embed.column` filters and ordering on an embedded table are left to the select check.
          if (method === 'order' && /foreignTable|referencedTable/.test(node.arguments[1]?.getText() ?? '')) continue
          for (const raw of strings(node.arguments[0]) ?? []) {
            const column = raw.split('->')[0]
            if (column.includes('.') || computed.has(`${table}.${column}`)) continue
            if (!columns.get(table).has(column) && !PENDING[`${table}.${column}`]) found.push(`${table}.${column} does not exist (.${method})`)
          }
        }
      }
      if (!found.length || lines.slice(Math.max(0, line - 2), line + 1).some((l) => /schema-check-ok: \S/.test(l))) return
      // A list chosen between tables (a ternary) is fine if it is right for one of them.
      if (tables.length > 1 && found.length < tables.length) return
      for (const p of found) problems.push(`${where} ${p}`)
    }
    visit(sf)
  }
  return { problems, unchecked, selects }
}

function walk(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) {
      if (!['__tests__', 'node_modules', 'test-helpers'].includes(e.name)) walk(p, out)
    } else if (/\.tsx?$/.test(e.name) && !/\.(test|spec|d)\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

const args = process.argv.slice(2)
const named = args.filter((a) => !a.startsWith('--')).map((a) => resolve(a))
const files = named.length ? named : ['app', 'components', 'lib', 'hooks'].flatMap((d) => walk(join(ROOT, d))).concat(join(ROOT, 'middleware.ts'))
const { problems, unchecked, selects } = check(files)
if (args.includes('--skipped')) console.log(unchecked.join('\n'))
if (problems.length) {
  console.error(problems.join('\n'))
  console.error(`\nschema check: ${problems.length} name(s) the database does not have. Fix the query; if a migration added it, refresh the snapshot (scripts/schema-check/refresh.mjs).`)
  process.exitCode = 1
} else console.log(`schema check: ${selects} column lists ok, ${unchecked.length} not readable statically`)
