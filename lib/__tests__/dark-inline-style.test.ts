/**
 * Inline `style` colors do not flip in dark mode, so on a staff screen a literal dark text color, or a literal light surface
 * with no literal text color of its own, is unreadable there. Use `rgb(var(--p-…, r g b))` (lib/theme-tokens.ts) instead.
 * Light-only files are skipped. A shape with no text on it says so with a `contrast-ok` comment on its line.
 */
import { execFileSync } from 'child_process'
import { readFileSync } from 'fs'
import ts from 'typescript'

import { contrast } from '@/lib/company-look'
import { ARBITRARY, DARK } from '@/lib/theme-tokens'

/** Customer, signing, crew, canvass, print and sign-in code: never dark. */
const LIGHT_ONLY = /^(app\/\(canvass-app\)|app\/(sign|q|r|m|s|pay|book|po|portal|crew|comp-agreements|contracts\/sign|change-orders\/sign|dev-harness)\/)|\/print\/|components\/(crew|portal|signing\/SignerFlow|selections\/SelectionClient|landing)|PDF|Pdf|app\/page\.tsx$|AuthShell|appointment-cards/

const hex = (s: string): string | null => {
  const v = s === 'white' ? '#ffffff' : s === 'black' ? '#000000' : s
  if (/^#[0-9a-f]{3}$/i.test(v)) return v.replace(/[0-9a-f]/gi, '$&$&')
  return /^#[0-9a-f]{6}$/i.test(v) ? v : null
}

function findings(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const consts = new Map<string, string>()
  const out: string[] = []
  const lines = source.split('\n')
  const literals = (n: ts.Node): string[] => {
    if (ts.isStringLiteralLike(n)) return hex(n.text) ? [hex(n.text)!] : []
    if (ts.isIdentifier(n)) return consts.has(n.text) ? [consts.get(n.text)!] : []
    if (ts.isConditionalExpression(n)) return [...literals(n.whenTrue), ...literals(n.whenFalse)]
    if (ts.isBinaryExpression(n)) return [...literals(n.left), ...literals(n.right)]
    if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n)) return literals(n.expression)
    return []
  }
  const visit = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isStringLiteralLike(n.initializer) && hex(n.initializer.text)) consts.set(n.name.text, hex(n.initializer.text)!)
    if (ts.isObjectLiteralExpression(n)) {
      const get = (...names: string[]) => n.properties.flatMap((p) => (ts.isPropertyAssignment(p) && names.includes(p.name.getText(sf)) ? [p] : []))
      const fg = get('color')
      const bg = get('background', 'backgroundColor')
      const text = fg.flatMap((p) => literals(p.initializer))
      const surfaces = bg.flatMap((p) => literals(p.initializer))
      const at = (p: ts.Node) => sf.getLineAndCharacterOfPosition(p.getStart(sf)).line
      const excused = (p: ts.Node) => /contrast-ok/.test(lines[at(p)])
      // Only style objects: a data row with a `color` swatch has other keys (label, id) and is not one.
      const isStyle = !n.properties.some((p) => p.name && /^(id|label|name|key|bg|fg|accent_color|category)$/.test(p.name.getText(sf)))
      if (isStyle && !surfaces.length) for (const p of fg) if (literals(p.initializer).some((c) => contrast(c, DARK.panel) < 3)) out.push(`${file}:${at(p) + 1} dark inline text ${p.initializer.getText(sf)}`)
      if (isStyle && !text.length) for (const p of bg) if (!excused(p) && literals(p.initializer).some((c) => contrast(DARK.ink, c) < 3)) out.push(`${file}:${at(p) + 1} light inline surface ${p.initializer.getText(sf)}`)
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

it('the scan catches both shapes of the bug, and lets a self-contained pair through', () => {
  expect(findings('a.tsx', "const a = <p style={{ color: '#7c4a03' }}>x</p>")).toHaveLength(1)
  expect(findings('a.tsx', "const INK = '#2c2c2a'; const a = <p style={{ color: INK }}>x</p>")).toHaveLength(1)
  expect(findings('a.tsx', "const card = { background: '#fff', color: 'rgb(var(--p-t-ink, 44 44 42))' }")).toHaveLength(1)
  expect(findings('a.tsx', "const a = <p style={on ? { color: '#fff' } : { backgroundColor: '#e9e7e2' }}>x</p>")).toHaveLength(1)
  expect(findings('a.tsx', "const a = <p style={{ color: '#000000', backgroundColor: '#ffffff' }}>x</p>")).toEqual([])
  expect(findings('a.tsx', "const a = <p style={{ color: '#fff', background: '#1B3A6B' }}>x</p>")).toEqual([])
})

it('no staff screen has inline colors that stay put while dark mode flips the rest', () => {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'app/**/*.tsx', 'components/**/*.tsx'], { encoding: 'utf8' }).split('\n').filter(Boolean)
  const bad = files.filter((f) => !LIGHT_ONLY.test(f)).flatMap((f) => {
    const source = readFileSync(f, 'utf8')
    // A page that is light-only as a whole says so on its root.
    return /<(div|main)[^>]*\bdata-light-only\b[^>]*(min-h-screen|min-h-dvh)/.test(source) ? [] : findings(f, source)
  })
  expect(bad).toEqual([])
})

it('every inline --p-hex variable has a dark value', () => {
  const used = execFileSync('git', ['grep', '-hoE', '--untracked', '-e', '--p-hex-(text|bg|border)-[0-9a-fA-F]+', '--', 'app', 'components'], { encoding: 'utf8' }).split('\n').filter(Boolean)
  const known = (Object.keys(ARBITRARY) as (keyof typeof ARBITRARY)[]).flatMap((role) => ARBITRARY[role].map((c) => `--p-hex-${role}-${c.slice(1).toLowerCase()}`))
  expect(Array.from(new Set(used)).filter((v) => !known.includes(v.toLowerCase()))).toEqual([])
})
