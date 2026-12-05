/**
 * Pin: no code path re-links an EXISTING visit to a job (`work_orders.job_id` in an update / upsert).
 *
 * Why: crew labor on a visit with no job is costed to the visit (visit_labor_costs), and time on a job's visit to the job
 * (job_cost_lines, read by time_entries.production_job_id). Entries carry the job id stamped at the tap, so a visit moved
 * onto a job afterwards would be costed nowhere (docs/rules/time-clock.md "Known gap"). Whoever adds such a writer must also
 * move that visit's time entries onto the job and re-run syncTimeFeeds for them — then add the file to ALLOWED with a note.
 */
import fs from 'fs'
import path from 'path'
import ts from 'typescript'

const ROOTS = ['app', 'lib', 'components', 'hooks']
const ALLOWED: Record<string, string> = {}

function walk(dir: string, out: string[] = []): string[] {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name)
    if (f.isDirectory()) {
      if (['node_modules', '__tests__', '.next', 'test-helpers'].includes(f.name)) continue
      walk(p, out)
    } else if (/\.(ts|tsx)$/.test(f.name) && !/\.test\.tsx?$/.test(f.name)) out.push(p)
  }
  return out
}

const hasJobIdKey = (o: ts.ObjectLiteralExpression) =>
  o.properties.some((p) => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && p.name && /^['"]?job_id['"]?$/.test(p.name.getText()))

const isKnownObject = (e: ts.Expression): boolean =>
  ts.isObjectLiteralExpression(e) || (ts.isParenthesizedExpression(e) && isKnownObject(e.expression)) || (ts.isConditionalExpression(e) && isKnownObject(e.whenTrue) && isKnownObject(e.whenFalse))

/** Every `.update(x)` / `.upsert(x)` on a `.from('work_orders')` chain whose payload can carry job_id. */
function offenders(file: string): string[] {
  const src = fs.readFileSync(file, 'utf8')
  if (!/from\(\s*['"]work_orders['"]\s*\)/.test(src)) return []
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const decls = new Map<string, ts.Expression>()
  const assignsJobId = new Set<string>()
  const visitDecl = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) decls.set(n.name.text, n.initializer)
    // patch.job_id = … / patch['job_id'] = …
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const l = n.left
      if (ts.isPropertyAccessExpression(l) && l.name.text === 'job_id' && ts.isIdentifier(l.expression)) assignsJobId.add(l.expression.text)
      if (ts.isElementAccessExpression(l) && /^['"]job_id['"]$/.test(l.argumentExpression.getText()) && ts.isIdentifier(l.expression)) assignsJobId.add(l.expression.text)
    }
    ts.forEachChild(n, visitDecl)
  }
  visitDecl(sf)
  const out: string[] = []
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ['update', 'upsert'].includes(n.expression.name.text)) {
      const chain = n.expression.expression.getText()
      if (/from\(\s*['"]work_orders['"]\s*\)/.test(chain) && n.arguments[0]) {
        const arg = n.arguments[0]
        const risky = (e: ts.Expression): boolean => {
          if (ts.isParenthesizedExpression(e)) return risky(e.expression)
          if (ts.isConditionalExpression(e)) return risky(e.whenTrue) || risky(e.whenFalse)
          // A spread is fine only when it is itself a known object (literal, or a ternary of literals).
          if (ts.isObjectLiteralExpression(e)) return hasJobIdKey(e) || e.properties.some((p) => ts.isSpreadAssignment(p) && (!isKnownObject(p.expression) || risky(p.expression)))
          if (ts.isArrayLiteralExpression(e)) return e.elements.some((x) => risky(x as ts.Expression))
          if (ts.isIdentifier(e)) {
            if (assignsJobId.has(e.text)) return true
            const init = decls.get(e.text)
            return init ? risky(init) : false
          }
          return false
        }
        if (risky(arg)) out.push(`${file}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`)
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

describe('nothing re-links an existing visit to a job', () => {
  it('no update / upsert on work_orders sets job_id (or spreads an unknown object into the patch)', () => {
    const found = ROOTS.flatMap((r) => walk(path.join(process.cwd(), r))).flatMap(offenders).map((x) => path.relative(process.cwd(), x))
    expect(found.filter((x) => !ALLOWED[x.split(':')[0]])).toEqual([])
  })

  it('no SQL migration sets work_orders.job_id on existing rows (060 is the one-time backfill that created the link)', () => {
    const dir = path.join(process.cwd(), 'supabase', 'migrations')
    const hits = fs.readdirSync(dir).filter((f) => /^\d.*\.sql$/.test(f)).filter((f) => {
      const sql = fs.readFileSync(path.join(dir, f), 'utf8').replace(/--.*$/gm, '')
      return Array.from(sql.matchAll(/update\s+(?:public\.)?work_orders\s+(?:\w+\s+)?set([^;]*)/gi)).some((m) => /\bjob_id\s*=/i.test(m[1]))
    })
    expect(hits).toEqual(['060_job_centric_ops.sql'])
  })

  it('the scanner catches a literal, a variable and a later assignment (self-test)', () => {
    const tmp = path.join(process.cwd(), 'lib', '__tests__', '__visit_job_link_fixture.ts')
    fs.writeFileSync(tmp, [
      "db.from('work_orders').update({ job_id: j }).eq('id', id)",
      "const p = { status: 'x', job_id: j }; db.from('work_orders').update(p)",
      "const q: Record<string, unknown> = {}; q.job_id = j; db.from('work_orders').update(q)",
      "db.from('work_orders').update({ status: 'done', ...(a ? {} : { status: 'p' }) })",
      "db.from('work_orders').update({ ...(a ? {} : { job_id: j }) })",
    ].join('\n'))
    try {
      expect(offenders(tmp).map((x) => Number(x.split(':').pop()))).toEqual([1, 2, 3, 5])
    } finally {
      fs.unlinkSync(tmp)
    }
  })
})
