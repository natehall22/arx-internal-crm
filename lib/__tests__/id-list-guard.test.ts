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

import { ID_CHUNK_SIZE } from '@/lib/id-chunks'
import { IN_CHUNK } from '@/lib/supabase-fetch-all-pages'
import { STOP_IDS_PER_READ } from '@/lib/time-tracking-db'

const BASELINE = 'scripts/id-list-baseline.json'
const MOST = 200
/** Chunk sizes other files import, all 200 or less (pinned below). */
const KNOWN_SIZES: Record<string, number> = { IN_CHUNK, ID_CHUNK_SIZE, STOP_IDS_PER_READ }

/** Lines with `.in(<id column>, <list>)`, or the same said as `.filter(…, 'in', …)` / `.not(…, 'in', …)`, where the list is neither written out nor a chunk of at most 200. */
export function unboundedIdLists(file: string, src: string): number[] {
  if (!/\.in\(|['"]in['"]/.test(src)) return []
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const lines = src.split('\n')
  const bare = (e: ts.Expression): ts.Expression => (ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) ? bare(e.expression) : e)
  /** A number, a const of this file holding one, or a size other files share; null = cannot be read. */
  const size = (e: ts.Expression): number | null => (ts.isNumericLiteral(e) ? Number(e.text) : Number(new RegExp(`const ${e.getText(sf).replace(/\W/g, '\\$&')} = (\\d+)\\b`).exec(src)?.[1] ?? NaN) || KNOWN_SIZES[e.getText(sf)] || null)
  /** `list.slice(i, i + 100)`; a size that cannot be read is taken as fine. */
  const isSlice = (e: ts.Expression): boolean => {
    const v = bare(e)
    if (!ts.isCallExpression(v) || !ts.isPropertyAccessExpression(v.expression)) return false
    if (v.expression.name.text === 'map') return isSlice(v.expression.expression)
    if (v.expression.name.text !== 'slice' || v.arguments.length !== 2) return false
    const end = v.arguments[1]
    return ((ts.isBinaryExpression(end) ? size(end.right) : size(end)) ?? 0) <= MOST
  }
  /** The code asks for chunks (`selectIn`, `chunks(ids)`, `inChunks(…)`), and no chunk size written in it is over the most. */
  const makesChunks = (node: ts.Node): boolean => {
    let made = false
    let tooBig = false
    const look = (n: ts.Node) => {
      if (ts.isCallExpression(n) && /selectIn|chunk/i.test(n.expression.getText(sf).split('.').pop()!)) {
        made = true
        if (/chunk/i.test(n.expression.getText(sf)) && n.arguments[1] && !ts.isArrowFunction(n.arguments[1]) && (size(n.arguments[1]) ?? 0) > MOST) tooBig = true
      } else if (ts.isIdentifier(n) && /chunk/i.test(n.text)) made = true
      if (!ts.isArrowFunction(n) && !ts.isFunctionExpression(n)) ts.forEachChild(n, look)
    }
    look(node)
    return made && !tooBig
  }
  const isChunk = (e: ts.Expression): boolean => {
    const v = bare(e)
    if (ts.isArrayLiteralExpression(v)) return v.elements.every((x) => !ts.isSpreadElement(x))
    if (isSlice(v)) return true
    if (!ts.isIdentifier(v)) return false
    for (let p: ts.Node = v; p; p = p.parent) {
      if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && p.parameters.some((q) => q.name.getText(sf) === v.text)) {
        return ts.isCallExpression(p.parent) && makesChunks(p.parent)
      }
      if (ts.isForOfStatement(p) && ts.isVariableDeclarationList(p.initializer) && p.initializer.declarations[0].name.getText(sf) === v.text) return makesChunks(p.expression)
      if (ts.isBlock(p) || ts.isSourceFile(p)) {
        for (const s of p.statements) if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (d.name.getText(sf) === v.text) return !!d.initializer && isSlice(d.initializer)
      }
    }
    return false
  }
  /** `(${part.join(',')})` of a chunk, or a list written out. */
  const isWrittenChunk = (e: ts.Expression): boolean => {
    if (ts.isStringLiteralLike(e)) return true
    return ts.isTemplateExpression(e) && e.templateSpans.every(({ expression: x }) => ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && x.expression.name.text === 'join' && isChunk(x.expression.expression))
  }
  const found: number[] = []
  const visit = (node: ts.Node) => {
    const method = ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : ''
    const args = ts.isCallExpression(node) ? node.arguments : []
    const plain = method === 'in' && args.length === 2
    const said = (method === 'filter' || method === 'not') && args.length === 3 && ts.isStringLiteralLike(args[1]) && args[1].text === 'in'
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && (plain || said)) {
      const column = args[0]
      const list = args[args.length - 1]
      const line = sf.getLineAndCharacterOfPosition(node.expression.name.getStart(sf)).line
      if ((!ts.isStringLiteralLike(column) || /^id$|_id$/.test(column.text)) && !(plain ? isChunk(list) : isWrittenChunk(list)) && !/id-list-ok: \S/.test(lines[line])) found.push(line + 1)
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
  expect(at("chunks(ids, 400).map((part) => db.in('id', part))")).toBe(1)
  expect(at("chunks(ids, BIG).map((part) => db.in('id', part))")).toBe(1)
  expect(at("for (const part of chunks(ids, 400)) { db.in('id', part) }")).toBe(1)
  expect(at("mapLimit(chunks(ids, 400), 6, (part) => db.in('id', part))")).toBe(1)
  expect(at("db.filter('id', 'in', `(${ids.join(',')})`)")).toBe(1)
  expect(at("db.not('id', 'in', `(${ids.join(',')})`)")).toBe(1)
  expect(at("db.filter('job_id', 'in', text)")).toBe(1)
  expect(at("chunks(ids).map((part) => db.filter('id', 'in', `(${part.join(',')})`))")).toBe(0)
  expect(at("db.not('id', 'in', '(a,b)').not('status', 'in', open)")).toBe(0)
  expect(at("rows.filter((r) => r.id === id)")).toBe(0)
  expect(at("chunks(ids, 200).map((part) => db.in('id', part))")).toBe(0)
  expect(at("mapLimit(chunks(ids, IN_CHUNK), 6, (part) => db.in('id', part))")).toBe(0)
  expect(Math.max(...Object.values(KNOWN_SIZES))).toBeLessThanOrEqual(MOST)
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
