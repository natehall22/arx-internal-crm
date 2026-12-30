/** @jest-environment node */
/**
 * A whole id list in one `.in()` breaks at about 410 ids: the address passes 16 KB and the read fails (KR-150). New reads by a list of
 * ids go through `selectIn` (lib/supabase-fetch-all-pages.ts). What was there before is counted per file in
 * scripts/id-list-baseline.json, which only goes down. A list that can never grow: `// id-list-ok: <why>` on the line.
 * Not seen: ids written into an `.or('x.in.(…)')` string.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import ts from 'typescript'

const BASELINE = 'scripts/id-list-baseline.json'
const MOST = 200

/** Lines with `.in(<id column>, <list>)` where the list is neither written out nor a chunk. */
export function unboundedIdLists(file: string, src: string): number[] {
  if (!src.includes('.in(')) return []
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const lines = src.split('\n')
  const bare = (e: ts.Expression): ts.Expression => (ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) ? bare(e.expression) : e)
  /** A number, or a const of this file holding one. */
  const size = (e: ts.Expression): number | null => (ts.isNumericLiteral(e) ? Number(e.text) : Number(new RegExp(`const ${e.getText(sf)} = (\\d+)\\b`).exec(src)?.[1] ?? NaN) || null)
  /** `list.slice(i, i + 100)`; a size that cannot be read is taken as fine. */
  const isSlice = (e: ts.Expression): boolean => {
    const v = bare(e)
    if (!ts.isCallExpression(v) || !ts.isPropertyAccessExpression(v.expression)) return false
    if (v.expression.name.text === 'map') return isSlice(v.expression.expression)
    if (v.expression.name.text !== 'slice' || v.arguments.length !== 2) return false
    const end = v.arguments[1]
    return ((ts.isBinaryExpression(end) ? size(end.right) : size(end)) ?? 0) <= MOST
  }
  const isChunk = (e: ts.Expression): boolean => {
    const v = bare(e)
    if (ts.isArrayLiteralExpression(v)) return v.elements.every((x) => !ts.isSpreadElement(x))
    if (isSlice(v)) return true
    if (!ts.isIdentifier(v)) return false
    for (let p: ts.Node = v; p; p = p.parent) {
      if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && p.parameters.some((q) => q.name.getText(sf) === v.text)) {
        return ts.isCallExpression(p.parent) && /selectIn|chunk/i.test(src.slice(p.parent.getStart(sf), p.getStart(sf)))
      }
      if (ts.isForOfStatement(p) && ts.isVariableDeclarationList(p.initializer) && p.initializer.declarations[0].name.getText(sf) === v.text) return /chunk/i.test(p.expression.getText(sf))
      if (ts.isBlock(p) || ts.isSourceFile(p)) {
        for (const s of p.statements) if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (d.name.getText(sf) === v.text) return !!d.initializer && isSlice(d.initializer)
      }
    }
    return false
  }
  const found: number[] = []
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'in' && node.arguments.length === 2) {
      const [column, list] = node.arguments
      const line = sf.getLineAndCharacterOfPosition(node.expression.name.getStart(sf)).line
      if ((!ts.isStringLiteralLike(column) || /^id$|_id$/.test(column.text)) && !isChunk(list) && !/id-list-ok: \S/.test(lines[line])) found.push(line + 1)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return found
}

const at = (body: string) => unboundedIdLists('x.ts', `const BIG = 400\n${body}`).length

it('what counts and what does not', () => {
  expect(at("db.from('a').in('id', ids)")).toBe(1)
  expect(at("db.from('a').in('job_id', rows.map((r) => r.id))")).toBe(1)
  expect(at("db.from('a').in('id', [...ids])")).toBe(1)
  expect(at("for (let i = 0; i < 9; i += 400) db.in('id', ids.slice(i, i + 400))")).toBe(1)
  expect(at("for (let i = 0; i < 9; i += BIG) db.in('id', ids.slice(i, i + BIG))")).toBe(1)
  expect(at("people.map((ids) => db.in('id', ids))")).toBe(1)
  expect(at("selectIn(ids, (part, from, to) => db.in('id', part).order('id').range(from, to))")).toBe(0)
  expect(at("chunks(ids).map((part) => db.in('id', part))")).toBe(0)
  expect(at("for (const part of chunks(ids)) { db.in('id', part) }")).toBe(0)
  expect(at("for (let i = 0; i < 9; i += 100) { const part = ids.slice(i, i + 100); db.in('id', part) }")).toBe(0)
  expect(at("db.in('id', [a, b]).in('status', open)")).toBe(0)
  expect(at("db.in('id', teamIds) // id-list-ok: one company's teams")).toBe(0)
})

it('no new whole id list in one read', () => {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', 'app', 'lib', 'components', 'hooks'], { encoding: 'utf8', maxBuffer: 64 << 20 })
    .split('\0').filter((f) => /\.tsx?$/.test(f) && !/__tests__|test-helpers|\.test\.|\.d\.ts$/.test(f))
  expect(files.length).toBeGreaterThan(1000)
  const now: Record<string, number[]> = {}
  for (const f of files.sort()) {
    let src = ''
    try { src = readFileSync(f, 'utf8') } catch { continue } // deleted, not committed yet
    const found = unboundedIdLists(f, src)
    if (found.length) now[f] = found
  }
  const allowed = JSON.parse(readFileSync(BASELINE, 'utf8')) as Record<string, number>
  const grew = Object.entries(now).filter(([f, l]) => l.length > (allowed[f] ?? 0)).map(([f, l]) => `${f}: ${l.length} now, ${allowed[f] ?? 0} before (lines ${l.join(', ')})`)
  if (grew.length) throw new Error(`A whole id list in one .in() breaks at about 410 ids. Read it with selectIn (lib/supabase-fetch-all-pages.ts), or say why it cannot grow: // id-list-ok: <why>\n${grew.join('\n')}`)
  const counts: Record<string, number> = Object.fromEntries(Object.entries(now).map(([f, l]) => [f, l.length]))
  if (process.env.LOWER_ID_LIST_BASELINE) writeFileSync(BASELINE, JSON.stringify(counts, null, 2) + '\n')
  else if (Object.entries(allowed).some(([f, was]) => (counts[f] ?? 0) < was)) throw new Error(`Fewer than the baseline allows: lock that in with LOWER_ID_LIST_BASELINE=1 npx jest lib/__tests__/id-list-guard.test.ts`)
})
