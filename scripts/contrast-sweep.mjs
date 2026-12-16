#!/usr/bin/env node
// Contrast sweep: finds (and fixes) light-gray TEXT on light surfaces so secondary text stays readable in direct sun.
// Re-runnable and idempotent: run it again after merging other branches and it only touches what those branches added.
//
//   node scripts/contrast-sweep.mjs            apply the fixes in place
//   node scripts/contrast-sweep.mjs --check    change nothing; exit 1 if anything fixable is left (this is the guard)
//   node scripts/contrast-sweep.mjs --report   counts (raw + classified) and the skipped files; change nothing
//   add --verbose to list every occurrence with its decision
//
// What it rewrites (Tailwind classes inside string/template literals in app/, components/, hooks/):
//   text-{gray|slate|zinc|neutral|stone}-300 / -400  ->  -600        (white: 2.5:1 / 2.5:1  ->  7.6:1)
//   text-{...}-500                                    ->  -700        (4.8:1 -> 10.3:1)
//   placeholder-{...}-N and placeholder:text-{...}-N  ->  at least -500
//   text-[#9ca3af] style arbitrary light hex, and `color: '#9ca3af'` in style objects (same two steps)
// Disabled states (2026-12-04, Nathan: an unreadable disabled Save Draft button):
//   disabled:text-{gray...}-300/400/500, and a `disabled ? 'text-gray-400' : ...` branch, are fixed like any other text.
//   disabled:opacity-40/50/60 (a faded button is what made disabled text vanish) is rewritten:
//     solid dark fill + white text  ->  disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400   (about 11:1)
//     a boxed control (input/select/textarea, or has a border / light fill) -> disabled:bg-gray-200 disabled:text-ink (+ disabled:border-gray-300 if it has a border)
//     plain text / icon button (no box)  ->  disabled:text-ink
//   A light disabled:text-white / gray-50..200 is rewritten to disabled:text-ink (white-on-gray-100 vanished). Existing
//   disabled:bg-* / disabled:text-* / disabled:border-* are kept, never doubled.
//   The shared components/ui/button.tsx carries the same look, so a plain <Button disabled> needs nothing from this script.
// Variants (md:, hover:, ...) and /opacity suffixes are handled; an opacity suffix is dropped (it would lower contrast again).
//
// What it never touches (each is counted and, for files, listed):
//   dark surfaces  - the element or a lexical ancestor has a dark bg (gray-500+ / any color 500+ / black / dark hex / dark gradient
//                    stop / bg-ink), or light text (text-white, text-gray-50..200) with no light bg; whole files that are mostly dark
//   uncertain      - a match with no background anywhere above it in a file that does contain dark surfaces (render helpers, shared
//                    pieces used inside a dark parent from another file). Left alone; listed for a human.
//   (disabled states are NOT skipped any more: text must be readable when inactive too, 2026-12-04)
//   icons          - <svg>, lucide/heroicons components (color of an icon, not text)
//   excluded paths - PDF generators, the canvass app + canvass map overlays, the Nav shell
//   anything on a line (or the line below) marked `contrast-ok` - use it, with a reason, for text that sits on a photo/map.
// Known limit: a component whose dark parent lives in ANOTHER file cannot be seen; the dark-file list below is the safety net.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')

process.chdir(execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim())

const args = new Set(process.argv.slice(2))
const CHECK = args.has('--check')
const REPORT = args.has('--report')
const VERBOSE = args.has('--verbose')
const FIX_UNCERTAIN = args.has('--fix-uncertain') // one-off: treat 'no surface found' matches as light (after a human reviewed them)

const ROOTS = /^(app|components|hooks)\//
const EXT = /\.(tsx|ts|jsx|js)$/
const EXCLUDED_PATH = [
  [/pdf/i, 'PDF generator (golden hashes, handled separately)'],
  [/^app\/\(canvass-app\)\/canvass\/components\/CanvassMap\.tsx$/, 'canvass map (text on satellite imagery, handled separately)'],
  [/^components\/Nav\.tsx$/, 'Nav shell (dark sidebar / header / bottom bar)'],
  [/(^|\/)__tests__\/|\.(test|spec)\.[a-z]+$/, 'test'],
]

const PALETTE = 'gray|slate|zinc|neutral|stone'
const COLORS = 'gray|slate|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose'
const TEXT_MAP = { 300: 600, 400: 600, 500: 700 }
const HEX_TO_600 = new Set(['#9ca3af', '#d1d5db', '#a1a1aa', '#94a3b8', '#d4d4d8', '#cbd5e1', '#a3a3a3', '#a8a29e', '#d4d4d4', '#d6d3d1'])
const HEX_TO_700 = new Set(['#6b7280', '#71717a', '#64748b', '#737373', '#78716c'])
const HEX_600 = '#4b5563'
const HEX_700 = '#374151'

// ---------- class-token helpers ----------
const RESPONSIVE = /^(sm|md|lg|xl|2xl|max-[a-z0-9\[\]]+|min-[a-z0-9\[\]]+)$/
// Splits `md:hover:!text-gray-400/70` on top-level colons (not inside [..]).
function splitToken(tok) {
  const parts = []
  let depth = 0, cur = ''
  for (const ch of tok) {
    if (ch === '[') depth++
    if (ch === ']') depth--
    if (ch === ':' && depth === 0) { parts.push(cur); cur = '' } else cur += ch
  }
  parts.push(cur)
  const base = parts.pop()
  return { variants: parts, base }
}
const onlyResponsive = (variants) => variants.every((v) => RESPONSIVE.test(v))

function hexLum(hex) {
  let h = hex.replace('#', '')
  if (h.length === 3) h = [...h].map((c) => c + c).join('')
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(h)) return null
  const c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}

// 'dark' | 'light' | null for a background-ish base class (bg-*, from-*, via-*, to-*).
function bgKind(base) {
  const m = /^(bg|from|via|to)-(.+)$/.exec(base.replace(/^!/, ''))
  if (!m) return null
  const [, kind, restRaw] = m
  const alphaM = /^(.*?)\/(\d+|\[[^\]]+\])$/.exec(restRaw)
  const rest = alphaM ? alphaM[1] : restRaw
  const hasAlpha = !!alphaM
  let r = null
  if (rest === 'black' || rest === 'ink' || rest === 'foreground' || rest === 'danger') r = 'dark'
  else if (rest === 'white' || rest === 'transparent' || rest === 'background' || rest === 'current' || /^surface(-|$)/.test(rest)) r = 'light'
  else if (/^brand-(50|100|200)$/.test(rest)) r = 'light'
  else if (/^brand/.test(rest)) r = 'dark'
  else if (new RegExp(`^(${COLORS})-(\\d{2,3})$`).test(rest)) r = Number(rest.split('-').pop()) >= 500 ? 'dark' : 'light'
  else if (/^\[#[0-9a-fA-F]{3,8}\]$/.test(rest)) { const l = hexLum(rest.slice(1, -1)); r = l == null ? 'dark' : l < 0.35 ? 'dark' : 'light' }
  else if (kind === 'bg' && /^\[(url|image|linear|radial|conic|var|rgb|hsl|color)/.test(rest)) r = 'dark' // unknown surface: be conservative
  else return null // bg-cover, bg-center, bg-gradient-to-r, bg-clip-*, ... not a colour
  if (r === 'light' && hasAlpha) return null // translucent light surface: look further up
  return r
}
const LIGHT_TEXT = new RegExp(`^!?text-(white|(${PALETTE})-(50|100|200))(/\\d+)?$`)

// ---------- AST ----------
const isStringish = (n) => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)

function fragTokens(node, sf) {
  const start = node.getStart(sf)
  const text = sf.text.slice(start, node.end)
  const out = []
  const re = /\S+/g
  let m
  while ((m = re.exec(text))) {
    const tokEnd = m.index + m[0].length
    // A token glued to a `${...}` boundary is only half a class name: skip it.
    if ((ts.isTemplateHead(node) || ts.isTemplateMiddle(node)) && tokEnd >= text.length - 2) continue
    if ((ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && m.index <= 1) continue
    out.push({ tok: m[0].replace(/^[`'"}]+|[`'"{$]+$/g, ''), idx: start + m.index + (m[0].length - m[0].replace(/^[`'"}]+/, '').length) })
  }
  return out
}

// Path of conditional branches a node sits in, to tell exclusive alternatives (a ? 'x' : 'y') from siblings.
function branchPath(node) {
  const path = []
  for (let n = node; n.parent; n = n.parent) {
    const p = n.parent
    if (ts.isConditionalExpression(p)) {
      if (p.whenTrue === n) path.push([p, 'T'])
      else if (p.whenFalse === n) path.push([p, 'F'])
    }
  }
  return path
}
// Two fragments are alternatives when they sit in opposite branches of the same conditional, or of two conditionals with the
// identical test text (`isSelected ? 'bg-indigo-600' : 'bg-white'` on a parent and `isSelected ? 'text-white' : 'text-gray-500'` on a child).
const condText = (c) => c.condition.getText()
const exclusive = (a, b) => a.some(([c, s]) => b.some(([c2, s2]) => s !== s2 && (c === c2 || condText(c) === condText(c2))))

function attrFragments(attr) {
  const frags = []
  const visit = (n) => {
    if (isStringish(n)) frags.push(n)
    ts.forEachChild(n, visit)
  }
  if (attr.initializer) visit(attr.initializer)
  return frags
}

const ICON_SOURCES = /^(lucide-react|@heroicons\/|react-icons|@radix-ui\/react-icons|@phosphor-icons|@tabler\/icons)/

function analyseFile(file, src) {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const iconNames = new Set()
  sf.forEachChild((n) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && ICON_SOURCES.test(n.moduleSpecifier.text)) {
      const c = n.importClause
      if (c?.name) iconNames.add(c.name.text)
      if (c?.namedBindings && ts.isNamedImports(c.namedBindings)) c.namedBindings.elements.forEach((e) => iconNames.add(e.name.text))
    }
  })

  // ---- file-level surface census (state variants ignored) ----
  let darkCount = 0, lightCount = 0
  const census = (n) => {
    if (isStringish(n)) {
      for (const { tok } of fragTokens(n, sf)) {
        const { variants, base } = splitToken(tok)
        if (!onlyResponsive(variants)) continue
        const k = bgKind(base)
        if (k === 'dark') darkCount++
        else if (k === 'light') lightCount++
      }
    }
    ts.forEachChild(n, census)
  }
  census(sf)
  // A dark *container* (an element that wraps others, not a button/badge/input) is what can sit above a helper's text.
  let darkContainers = 0, lightContainers = 0
  const censusContainers = (n) => {
    if (ts.isJsxElement(n)) {
      const t = n.openingElement.tagName.getText(sf)
      if (!/^(button|a|span|input|label|select|option|textarea|Link|Button|Badge)$/.test(t) && n.children.some((c) => ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c))) {
        const d = decideFragments((n.openingElement.attributes?.properties ?? []).filter((a) => ts.isJsxAttribute(a) && /class/i.test(a.name.getText(sf))).flatMap(attrFragments), null)
        if (d === 'dark' || styleBg(n.openingElement) === 'dark') darkContainers++
        else if (d === 'light') lightContainers++
      }
    }
    ts.forEachChild(n, censusContainers)
  }
  const hasDarkLater = () => darkContainers > 0

  // ---- context of a JSX element's own classes ----
  const elementOf = (node) => {
    for (let n = node; n; n = n.parent) {
      if (ts.isJsxAttribute(n)) {
        const el = n.parent?.parent
        return { attr: n, el }
      }
    }
    return null
  }
  const classAttrs = (opening) => (opening.attributes?.properties ?? []).filter((a) => ts.isJsxAttribute(a) && /class/i.test(a.name.getText(sf)))
  const tagName = (opening) => opening.tagName.getText(sf)

  function decideFragments(frags, matchBranch) {
    let dark = false, light = false
    for (const f of frags) {
      if (matchBranch && exclusive(branchPath(f), matchBranch)) continue
      for (const { tok } of fragTokens(f, sf)) {
        const { variants, base } = splitToken(tok)
        if (!onlyResponsive(variants)) continue
        const k = bgKind(base)
        if (k === 'dark') dark = true
        else if (k === 'light') light = true
        else if (LIGHT_TEXT.test(base)) dark = dark || 'text'
      }
    }
    if (dark === true) return 'dark'
    if (light) return 'light'
    if (dark === 'text') return 'dark'
    return 'none'
  }
  function styleBg(opening) {
    for (const a of opening.attributes?.properties ?? []) {
      if (ts.isJsxAttribute(a) && a.name.getText(sf) === 'style' && a.initializer) {
        const t = a.initializer.getText(sf)
        if (/background/i.test(t)) {
          const hexes = [...t.matchAll(/background(?:Color)?\s*:\s*['"`](#[0-9a-fA-F]{3,8})['"`]/g)]
          if (hexes.length && hexes.every((h) => (hexLum(h[1]) ?? 0) >= 0.35)) return 'light'
          return 'dark' // gradient, rgb(), variables, dark hex: unknown surfaces are treated as dark
        }
      }
    }
    return 'none'
  }

  // Walks from the match's element up its JSX ancestors; the nearest element with a decisive surface wins.
  function surfaceOf(matchNode) {
    const own = elementOf(matchNode)
    let el = own?.el
    if (!el) return null // not inside a JSX class attribute
    let first = true
    const mb = branchPath(matchNode)
    let climb = el
    while (climb) {
      if (ts.isJsxElement(climb)) {
        // the element's own opening tag was already judged (with branch exclusion) on the first pass
        if (climb.openingElement !== el) climb = climb.openingElement
        else { climb = climb.parent; continue }
      }
      if (ts.isJsxOpeningElement(climb) || ts.isJsxSelfClosingElement(climb)) {
        const frags = classAttrs(climb).flatMap(attrFragments)
        let d = decideFragments(frags, mb)
        const sb = styleBg(climb)
        if (sb === 'dark') d = 'dark'
        else if (sb === 'light' && d === 'none') d = 'light'
        if (d !== 'none') return d
        first = false
        if (ts.isJsxOpeningElement(climb)) climb = climb.parent // -> its JsxElement, then upward
      }
      climb = climb.parent
    }
    return 'none'
  }

  const edits = [] // {pos, len, to}
  const decisions = [] // for reporting
  const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line
  const lines = src.split('\n')
  const marked = (pos) => {
    const l = lineOf(pos)
    return /contrast-ok/.test(lines[l] ?? '') || /contrast-ok/.test(lines[l - 1] ?? '')
  }

  function decide(node, tokInfo) {
    const { tok, idx } = tokInfo
    const { variants, base: base0 } = splitToken(tok)
    const bang = base0.startsWith('!') ? '!' : ''
    const base = base0.replace(/^!/, '')
    let m = new RegExp(`^(text|placeholder)-(${PALETTE})-(300|400|500)(/\\d+)?$`).exec(base)
    let isPlaceholder = false, newBase = null
    if (m) {
      isPlaceholder = m[1] === 'placeholder' || variants.includes('placeholder')
      const step = Number(m[3])
      const target = isPlaceholder ? 500 : TEXT_MAP[step]
      if (isPlaceholder && step >= 500) return null // already at the floor
      newBase = `${m[1]}-${m[2]}-${target}`
    } else if ((m = /^text-\[(#[0-9a-fA-F]{3,8})\]$/.exec(base))) {
      const h = m[1].toLowerCase()
      if (HEX_TO_600.has(h)) newBase = `text-[${HEX_600}]`
      else if (HEX_TO_700.has(h)) newBase = `text-[${HEX_700}]`
    }
    if (!newBase) return null
    const rec = { pos: idx, len: tok.length, line: lineOf(idx) + 1, from: tok, to: [...variants, bang + newBase].join(':'), reason: 'fix' }
    // ---- reasons to leave it alone ----
    if (marked(idx)) return { ...rec, reason: 'marked' }
    if (variants.includes('dark')) return { ...rec, reason: 'dark-context' }
    const isDisabledVariant = variants.some((v) => v === 'disabled')
    if (variants.some((v) => v.startsWith('['))) return { ...rec, reason: 'icon' } // [&>svg]:text-gray-400 targets an icon child
    // same-fragment surface
    const own = elementOf(node)
    if (own?.el) {
      const t = tagName(own.el)
      if (t === 'svg' || t === 'path' || t === 'circle' || iconNames.has(t)) return { ...rec, reason: 'icon' }
    }
    // dark in the same literal (e.g. 'bg-gray-900 text-gray-400' in a constant)
    const sameFrag = decideFragments([node], null)
    // `disabled:text-gray-400` on a dark button that turns light when disabled (disabled:bg-gray-200): the text sits on the light fill.
    const lightWhenDisabled = isDisabledVariant && fragTokens(node, sf).some(({ tok: t2 }) => { const v = splitToken(t2); return v.variants.includes('disabled') && bgKind(v.base) === 'light' })
    if (sameFrag === 'dark' && !lightWhenDisabled) return { ...rec, reason: 'dark-context' }
    const surf = surfaceOf(node)
    if (surf === 'dark' && !lightWhenDisabled) return { ...rec, reason: 'dark-context' }
    if (lightWhenDisabled) return rec
    if (surf === 'light' || sameFrag === 'light') return rec
    // no surface anywhere above/beside it
    if (hasDarkLater()) return { ...rec, reason: 'uncertain' }
    return rec
  }

  // A class constant (`const btn = '... disabled:...'`) that is later combined (`${btn} bg-x text-white`, cn(btn, ...)) cannot be judged
  // on its own: the fill comes from the caller. Never edit it; list it for a person (--check fails until it is resolved or marked).
  function sharedConstName(node) {
    let n = node
    while (n.parent && (ts.isTemplateExpression(n.parent) || ts.isTemplateSpan(n.parent) || ts.isParenthesizedExpression(n.parent) || ts.isAsExpression(n.parent))) n = n.parent
    const d = n.parent
    if (!d || !ts.isVariableDeclaration(d) || !ts.isIdentifier(d.name) || d.initializer !== n) return null
    const name = d.name.text
    const re = new RegExp(`\\$\\{\\s*${name}\\b|\\b${name}\\s*\\+|\\bcn\\([^)]*\\b${name}\\b|\\[\\s*${name}\\s*,[^\\]]*\\]\\.join`)
    return re.test(src.replace(sf.text.slice(d.getStart(sf), d.end), '')) ? name : null
  }
  // true when the element's resting text is already gray-600 or darker (or inherits), so gray-600 would not look "off".
  const GRAY_STEP = /^!?text-(?:gray|slate|zinc|neutral|stone)-(\d{2,3})$/
  function baseTextDark(own0) {
    const colors = own0.filter((v) => /^!?text-/.test(v.base) && (GRAY_STEP.test(v.base) || /^!?text-(?:white|black|ink|ink-muted|\[#|(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|brand)-\d)/.test(v.base)))
    if (!colors.length) return true // inherits the dark body colour
    return colors.every((v) => {
      const g = GRAY_STEP.exec(v.base)
      if (g) return Number(g[1]) >= 600
      if (/^!?text-(?:black|ink|ink-muted)$/.test(v.base)) return true
      const h = /^!?text-\[(#[0-9a-fA-F]{3,8})\]$/.exec(v.base)
      if (h) return (hexLum(h[1]) ?? 1) <= 0.2
      return false // a coloured / white text: turning it gray-600 is a visible change
    })
  }
  const boxedOf = (own0, tag) => /^(input|select|textarea)$/.test(tag) || own0.some((v) => /^border(-(?!0\b)[a-z0-9\[#\]/-]+)?$/.test(v.base) && !/^border-(x|y|t|b|l|r|s|e)\b/.test(v.base)) || own0.some((v) => /^!?bg-/.test(v.base) && bgKind(v.base) === 'light')
  // Cue for an unboxed control whose text is already dark: never a strikethrough (it reads as "removed/done"). An underlined inline link
  // loses its underline; anything else gets the gray fill. A disabled-while-busy button should also show the busy word (by hand).
  const cueFor = (own0) => (own0.some((v) => v.base === 'underline') ? ['disabled:no-underline', 'disabled:text-ink', 'disabled:cursor-not-allowed'] : ['disabled:bg-gray-200', 'disabled:text-ink', 'disabled:cursor-not-allowed'])

  // disabled:opacity-40/50/60 -> readable disabled look (see header). Judged on the element's whole class attribute.
  const DIS_OPACITY = /^disabled:opacity-(40|50|60|80)$/
  const DIS_LOOK = [['bg', 'disabled:bg-gray-200'], ['text', 'disabled:text-ink'], ['ring', 'disabled:ring-1 disabled:ring-inset disabled:ring-gray-400']]
  function decideOpacity(node, tokInfo) {
    const { tok, idx } = tokInfo
    const rec = { pos: idx, len: tok.length, line: lineOf(idx) + 1, from: tok, to: 'disabled:opacity-80', reason: 'fix' }
    if (marked(idx)) return { ...rec, reason: 'marked' }
    const own = elementOf(node)
    if (own?.el) {
      const t = tagName(own.el)
      if (t === 'svg' || t === 'path' || t === 'circle' || iconNames.has(t)) return { ...rec, reason: 'icon' }
    }
    const shared = own?.el ? null : sharedConstName(node)
    if (shared) return { ...rec, reason: 'shared', note: `const ${shared} is combined elsewhere` }
    const frags = own?.el ? classAttrs(own.el).flatMap(attrFragments) : [node]
    const mb = branchPath(node)
    const toks = frags.filter((f) => !exclusive(branchPath(f), mb)).flatMap((f) => fragTokens(f, sf)).map(({ tok: t2 }) => splitToken(t2))
    const own0 = toks.filter((v) => onlyResponsive(v.variants))
    const solid = own0.some((v) => /^!?bg-/.test(v.base) && bgKind(v.base) === 'dark') || own0.some((v) => /^from-/.test(v.base) && bgKind(v.base) === 'dark')
    const white = own0.some((v) => /^!?text-white$/.test(v.base))
    const has = (kind) => toks.some((v) => v.variants.includes('disabled') && new RegExp(`^${kind}-`).test(v.base))
    const tag = own?.el ? tagName(own.el) : ''
    const hasBorder = own0.some((v) => /^border(-(?!0\b)[a-z0-9\[#\]/-]+)?$/.test(v.base) && !/^border-(x|y|t|b|l|r|s|e)\b/.test(v.base))
    const hasFill = own0.some((v) => /^!?bg-/.test(v.base) && bgKind(v.base) === 'light')
    const boxed = /^(input|select|textarea)$/.test(tag) || hasBorder || hasFill
    let add
    if (solid && white) {
      add = DIS_LOOK.filter(([k]) => !has(k)).map(([, c]) => c)
      if (own0.some((v) => /^bg-gradient|^bg-\[(linear|radial)/.test(v.base))) add.unshift('disabled:bg-none')
    } else if (boxed) {
      add = [['bg', 'disabled:bg-gray-200'], ['text', 'disabled:text-ink'], ...(hasBorder ? [['border', 'disabled:border-gray-300']] : [])].filter(([k]) => !has(k)).map(([, c]) => c)
    } else {
      add = cueFor(own0).filter((c) => !toks.some((v) => v.variants.includes('disabled') && `disabled:${v.base}` === c) && !(c === 'disabled:text-ink' && has('text')) && !(c === 'disabled:bg-gray-200' && has('bg')))
    }
    rec.to = add.join(' ') || 'disabled:opacity-100'
    return rec
  }

  censusContainers(sf)
  const darkFile = (darkContainers >= 2 && darkContainers > lightContainers) || /\blogin-dark\b/.test(src)
  const visit = (node) => {
    if (isStringish(node)) {
      const text = node.getText(sf)
      if (/(text|placeholder)-(gray|slate|zinc|neutral|stone)-[345]00|text-\[#/.test(text)) {
        for (const ti of fragTokens(node, sf)) {
          const d = decide(node, ti)
          if (d) decisions.push(d)
        }
      }
    }
    if (isStringish(node) && /disabled:text-(white|gray-(50|100|200))(?![\d\w-])/.test(node.getText(sf))) {
      for (const ti of fragTokens(node, sf)) {
        const m = /^disabled:text-(white|gray-(50|100|200))$/.exec(ti.tok)
        if (!m) continue
        const own = elementOf(node)
        const toks = (own?.el ? classAttrs(own.el).flatMap(attrFragments) : [node]).flatMap((f) => fragTokens(f, sf)).map(({ tok: t2 }) => splitToken(t2))
        const darkWhenDisabled = toks.some((v) => v.variants.includes('disabled') && bgKind(v.base) === 'dark')
        const rec = { pos: ti.idx, len: ti.tok.length, line: lineOf(ti.idx) + 1, from: ti.tok, to: 'disabled:text-ink', reason: 'fix' }
        decisions.push(marked(ti.idx) ? { ...rec, reason: 'marked' } : darkWhenDisabled ? { ...rec, reason: 'dark-context' } : rec)
      }
    }
    // Retrofit: an unboxed control whose text is already dark and whose only disabled change is text-ink shows no change at all.
    if (isStringish(node) && /disabled:text-ink(?![\w-])/.test(node.getText(sf))) {
      for (const ti of fragTokens(node, sf)) {
        if (ti.tok !== 'disabled:text-ink') continue
        const own = elementOf(node)
        if (!own?.el) continue
        const t = tagName(own.el)
        if (t === 'svg' || iconNames.has(t)) continue
        const toks = classAttrs(own.el).flatMap(attrFragments).flatMap((f) => fragTokens(f, sf)).map(({ tok: t2 }) => splitToken(t2))
        const own0 = toks.filter((v) => onlyResponsive(v.variants))
        const dis = (re) => toks.some((v) => v.variants.includes('disabled') && re.test(v.base))
        if (dis(/^bg-/) || dis(/^no-underline$/) || boxedOf(own0, t) || !baseTextDark(own0)) continue
        if (own.el.attributes?.properties?.some((a) => ts.isJsxAttribute(a) && a.name.getText(sf) === 'style')) continue
        const rec = { pos: ti.idx, len: ti.tok.length, line: lineOf(ti.idx) + 1, from: ti.tok, to: cueFor(own0).filter((c) => !dis(new RegExp(`^${c.slice(9)}$`)) || c === 'disabled:text-ink').join(' '), reason: 'fix' }
        decisions.push(marked(ti.idx) ? { ...rec, reason: 'marked' } : rec)
      }
    }
    if (isStringish(node) && /disabled:opacity-(40|50|60|80)(?![\d])/.test(node.getText(sf))) {
      for (const ti of fragTokens(node, sf)) if (DIS_OPACITY.test(ti.tok)) decisions.push(decideOpacity(node, ti))
    }
    // A disabled control with an inline colour / background: inline style beats every disabled: class, so it looks live. Drop the style while disabled.
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const props = node.attributes?.properties ?? []
      const hasDisabled = props.some((a) => ts.isJsxAttribute(a) && a.name.getText(sf) === 'disabled' && a.initializer && !(ts.isStringLiteral(a.initializer)))
      const style = props.find((a) => ts.isJsxAttribute(a) && a.name.getText(sf) === 'style')
      if (hasDisabled && style?.initializer && ts.isJsxExpression(style.initializer) && style.initializer.expression && !ts.isConditionalExpression(style.initializer.expression) && (/(^|[\s{,])(background|backgroundColor)\s*:/.test(style.initializer.getText(sf)) || (/(^|[\s{,])(color|border|borderColor)\s*:/.test(style.initializer.getText(sf)) && !/disabled:bg-/.test(node.getText(sf)))) && !/disabled/.test(style.initializer.getText(sf))) {
        const pos = style.getStart(sf)
        decisions.push(marked(pos) ? { pos, len: 0, line: lineOf(pos) + 1, from: 'style', to: 'style', reason: 'marked' } : { pos, len: 0, line: lineOf(pos) + 1, from: 'style', to: 'style', reason: 'inline-style', note: 'disabled control with an inline background (or colour with no disabled:bg-): inline beats disabled: classes, so it looks live; use style={disabled ? undefined : {...}}' })
      }
    }
    // style={{ color: '#9ca3af' }} and any `color: '#hex'` object property
    if (ts.isPropertyAssignment(node) && node.name.getText(sf) === 'color' && ts.isStringLiteral(node.initializer)) {
      const h = node.initializer.text.toLowerCase()
      const to = HEX_TO_600.has(h) ? HEX_600 : HEX_TO_700.has(h) ? HEX_700 : null
      if (to) {
        const pos = node.initializer.getStart(sf) + 1
        const rec = { pos, len: h.length, line: lineOf(pos) + 1, from: h, to, reason: 'fix' }
        // surface: nearest JSX opening element above; unknown -> uncertain when the file has dark surfaces
        let d = rec
        if (marked(pos)) d = { ...rec, reason: 'marked' }
        else {
          let el = node
          while (el && !ts.isJsxOpeningElement(el) && !ts.isJsxSelfClosingElement(el)) el = el.parent
          if (el) {
            const t = tagName(el)
            if (t === 'svg' || iconNames.has(t)) d = { ...rec, reason: 'icon' }
          }
          if (d.reason === 'fix') {
            // the same element's / ancestors' surface
            let surf = 'none'
            for (let c0 = el; c0; c0 = c0.parent) {
              const c = ts.isJsxElement(c0) ? c0.openingElement : c0
              if (ts.isJsxOpeningElement(c) || ts.isJsxSelfClosingElement(c)) {
                let k = decideFragments(classAttrs(c).flatMap(attrFragments), null)
                const sb = styleBg(c)
                if (sb === 'dark') k = 'dark'
                else if (sb === 'light' && k === 'none') k = 'light'
                if (k !== 'none') { surf = k; break }
              }
            }
            if (surf === 'dark') d = { ...rec, reason: 'dark-context' }
            else if (surf === 'none' && hasDarkLater()) d = { ...rec, reason: 'uncertain' }
          }
        }
        decisions.push(d)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return { decisions, darkFile, darkCount: darkContainers, lightCount: lightContainers }
}

// ---------- run ----------
function listFiles() {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return [...new Set(out.split('\0'))].filter((f) => f && ROOTS.test(f) && EXT.test(f))
}
const CANDIDATE = /(text|placeholder)-(gray|slate|zinc|neutral|stone)-[345]00|text-\[#|color:\s*['"]#|disabled:opacity-(40|50|60|80)|disabled:text-(white|ink|gray-(50|100|200|600))/

const tally = { shared: 0, 'inline-style': 0, fix: 0, 'dark-file': 0, 'dark-context': 0, uncertain: 0, disabled: 0, icon: 0, marked: 0, 'excluded-path': 0 }
const skippedFiles = { path: [], dark: [] }
const uncertainFiles = new Map()
const rawCounts = { 'text gray/slate/zinc/neutral/stone 300/400/500': 0, 'placeholder light grays': 0, 'light hex (#9ca3af #6b7280 #a1a1aa …)': 0, 'muted-foreground var refs': 0 }
const byClass = {}
const changed = []
const human = [] // needs a person: shared class constants, inline-styled disabled controls
const verbose = []

for (const file of listFiles()) {
  let src
  try { src = readFileSync(file, 'utf8') } catch { continue }
  if (REPORT) {
    rawCounts['text gray/slate/zinc/neutral/stone 300/400/500'] += (src.match(/(?<![\w-])text-(gray|slate|zinc|neutral|stone)-(300|400|500)\b/g) ?? []).length
    rawCounts['placeholder light grays'] += (src.match(/placeholder(-|:text-)(gray|slate|zinc|neutral|stone)-(300|400)\b/g) ?? []).length
    rawCounts['light hex (#9ca3af #6b7280 #a1a1aa …)'] += (src.match(/#(9ca3af|6b7280|a1a1aa|94a3b8|d1d5db)\b/gi) ?? []).length
    rawCounts['muted-foreground var refs'] += (src.match(/muted-foreground/g) ?? []).length
    for (const m of src.matchAll(/(?<![\w-])text-(gray|slate|zinc|neutral|stone)-(300|400|500)\b/g)) byClass[m[0]] = (byClass[m[0]] ?? 0) + 1
  }
  if (!CANDIDATE.test(src)) continue
  const excl = EXCLUDED_PATH.find(([re]) => re.test(file))
  const { decisions, darkFile, darkCount, lightCount } = analyseFile(file, src)
  if (!decisions.length) continue
  if (excl) {
    if (excl[1] !== 'test') { tally['excluded-path'] += decisions.length; skippedFiles.path.push([file, excl[1], decisions.length]) }
    continue
  }
  if (darkFile) {
    tally['dark-file'] += decisions.length
    skippedFiles.dark.push([file, `${darkCount} dark vs ${lightCount} light container surfaces`, decisions.length, decisions.filter((d) => !/^disabled:opacity/.test(d.from)).length])
    continue
  }
  const edits = []
  for (const d of decisions) {
    tally[d.reason]++
    if (d.reason === 'shared' || d.reason === 'inline-style') human.push(`${file}:${d.line} ${d.note}`)
    if (d.reason === 'uncertain') uncertainFiles.set(file, (uncertainFiles.get(file) ?? 0) + 1)
    if (VERBOSE && d.reason !== 'fix') verbose.push(`${file}:${d.line} ${d.reason} ${d.from}`)
    if (d.reason === 'uncertain' && FIX_UNCERTAIN && /^(text|placeholder)-/.test(d.from.split(':').pop())) d.reason = 'fix' // class tokens only, never hex data colors
    if (d.reason === 'fix') { edits.push(d); if (VERBOSE) verbose.push(`${file}:${d.line} fix ${d.from} -> ${d.to}`) }
  }
  if (edits.length) {
    changed.push([file, edits.length])
    if (!CHECK && !REPORT) {
      let out = src
      for (const e of edits.sort((a, b) => b.pos - a.pos)) out = out.slice(0, e.pos) + e.to + out.slice(e.pos + e.len)
      // A fixed base colour can now equal its own hover colour (text-gray-500 hover:text-gray-700 became 700/700): keep the hover visible.
      out = out.replace(/(?<![\w-])text-(gray|slate|zinc|neutral|stone)-(600|700)([^"'`\n]*?)(?<![\w-])hover:text-\1-\2(?![\w\/-])/g, 'text-$1-$2$3hover:text-$1-900')
      writeFileSync(file, out)
    }
  }
}

if (REPORT) {
  console.log('RAW counts (every occurrence, any background):')
  for (const [k, v] of Object.entries(rawCounts)) console.log(`  ${String(v).padStart(5)}  ${k}`)
  console.log('  by class:', Object.entries(byClass).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(' '))
}
if (REPORT || VERBOSE || !CHECK) {
  console.log(`\nClassified occurrences: ${Object.entries(tally).map(([k, v]) => `${k}=${v}`).join('  ')}`)
  if (skippedFiles.dark.length) {
    console.log('\nSkipped as dark-themed files:')
    for (const [f, why, n] of skippedFiles.dark) console.log(`  ${f}  (${why}; ${n} matches left)`)
  }
  if (skippedFiles.path.length) {
    console.log('\nSkipped by path:')
    for (const [f, why, n] of skippedFiles.path) console.log(`  ${f}  (${why}; ${n})`)
  }
  if (uncertainFiles.size) {
    console.log('\nUncertain (no surface above them in a file with dark surfaces; left for a human):')
    for (const [f, n] of uncertainFiles) console.log(`  ${f}  (${n})`)
  }
  if (verbose.length) console.log('\n' + verbose.join('\n'))
}

// ---------- brand token pairs (olive) ----------
// brand-500 is 2.87:1 and brand-600 4.37:1 on white (both fail AA); brand-200 on brand-700 is 4.34:1. So:
//   - never white text on a bg-brand-{50,100,200,500,600} fill (use 700+; disabled primaries use opacity, not a light fill)
//   - never text-brand-{500,600} on a light surface (use 700+) and never text-brand-200 (use 100 on a dark fill, 800+ on white)
// Dark-themed files and `contrast-ok` lines are left alone.
const BRAND_DARK_FILES = [/^app\/admin\/sisu\/SisuHubNav\.tsx$/, /canvass/, /roof-measure/, /pdf/i, /(^|\/)__tests__\//]
const DARK_LINE = /bg-(gray|slate|zinc)-[789]00|bg-black|bg-ink|bg-brand-[789]00|from-gray-9|bg-\[#[0-3]/
const brandLight = '(?:50|100|200|500|600)'
const BRAND_WHITE_ON_LIGHT = new RegExp(`(?<![\\w-])(?:[a-z0-9-]+:)*bg-brand-${brandLight}(?![\\w/-])`)
const BRAND_TEXT_ON_WHITE = /(?<![\w-])(?:[a-z0-9-]+:)*text-brand-(?:500|600)(?![\w/-])/
const BRAND_TEXT_200 = /(?<![\w-])(?:[a-z0-9-]+:)*text-brand-200(?![\w/-])/
const brandViolations = []
for (const file of listFiles()) {
  if (BRAND_DARK_FILES.some((re) => re.test(file))) continue
  let src
  try { src = readFileSync(file, 'utf8') } catch { continue }
  if (!src.includes('brand-')) continue
  const lines = src.split('\n')
  lines.forEach((line, i) => {
    if (/contrast-ok/.test(line) || (i > 0 && /contrast-ok/.test(lines[i - 1]))) return
    if (BRAND_WHITE_ON_LIGHT.test(line) && /(?<![\w-])text-white(?![\w-])/.test(line)) brandViolations.push(`${file}:${i + 1} white text on a light brand fill (use brand-700+)`)
    else if (BRAND_TEXT_ON_WHITE.test(line) && !DARK_LINE.test(line)) brandViolations.push(`${file}:${i + 1} text-brand-500/600 fails AA on white (use brand-700+)`)
    else if (BRAND_TEXT_200.test(line)) brandViolations.push(`${file}:${i + 1} text-brand-200 is 4.34:1 on brand-700 (use brand-100)`)
  })
}
// ---------- inherited text colour (2026-12-04) ----------
// Text with NO colour class inherits body colour. app/globals.css once flipped that to #ededed under a dark OS, so every bare value
// (Send Agreement review, checkbox labels) went near-white on white cards, and the class sweep above could not see it (nothing to match).
//   - globals.css must not carry a prefers-color-scheme: dark block (the app is light only)
//   - the <span> label of a checkbox / radio must name a text colour
try {
  if (/prefers-color-scheme:\s*dark/.test(readFileSync('app/globals.css', 'utf8'))) brandViolations.push('app/globals.css: prefers-color-scheme: dark makes inherited text near-white on light cards (app is light only)')
} catch { /* no globals.css */ }
// A real colour class: text-white/black/ink, a palette or brand step (text-gray-700, text-brand-800), an arbitrary hex/var, inherit/current.
// text-sm / text-ui-sm / text-2xl / text-left are sizes and alignment, not colours.
const HAS_TEXT_COLOR = new RegExp(`(?:^|\\s)(?:[a-z0-9-]+:)*!?text-(?:white|black|ink|ink-muted|danger|inherit|current|(?:${COLORS}|brand|surface)-\\d{2,3}|\\[(?:#|rgb|hsl|var)[^\\]]*\\])(?![\\w-])`)
const CHOICE_SPAN = /<label[^>]*>\s*<input\s[^>]*?type=["'](?:checkbox|radio)["'](?:[^>]|=>)*?\/>\s*<span className="([^"]*)"/gs
for (const file of listFiles()) {
  if (BRAND_DARK_FILES.some((re) => re.test(file)) || EXCLUDED_PATH.some(([re]) => re.test(file))) continue
  let src
  try { src = readFileSync(file, 'utf8') } catch { continue }
  if (!/type=["'](checkbox|radio)["']/.test(src)) continue
  for (const m of src.matchAll(CHOICE_SPAN)) {
    if (HAS_TEXT_COLOR.test(m[1])) continue
    const line = src.slice(0, m.index).split('\n').length
    if (/contrast-ok/.test(src.split('\n')[line - 1] ?? '')) continue
    brandViolations.push(`${file}:${line} checkbox/radio label text has no colour class (inherits body colour; add text-ink)`)
  }
}
// A light disabled:text next to a light disabled:bg is invisible (white on gray-100 shipped once on Generate PDF).
// disabled:line-through reads as "removed / done" (and the clock crew toggles use line-through for "not selected"): never use it as the disabled cue.
for (const file of listFiles()) {
  if (EXCLUDED_PATH.some(([re]) => re.test(file))) continue
  let src
  try { src = readFileSync(file, 'utf8') } catch { continue }
  if (!src.includes('disabled:line-through')) continue
  src.split('\n').forEach((line, i) => { if (/(?<![\w-])disabled:line-through(?![\w-])/.test(line) && !/contrast-ok/.test(line)) brandViolations.push(`${file}:${i + 1} disabled:line-through reads as removed/done (use the gray fill, or drop the underline on a link, and show the busy word)`) })
}
const LIGHT_DIS_TEXT = /(?<![\w-])disabled:text-(?:white|gray-(?:50|100|200|300|400))(?![\w-])/
const LIGHT_DIS_BG = /(?<![\w-])disabled:bg-(?:white|gray-(?:50|100|200|300)|slate-(?:50|100|200)|brand-(?:50|100))(?![\w-])/
for (const file of listFiles()) {
  if (EXCLUDED_PATH.some(([re]) => re.test(file))) continue
  let src
  try { src = readFileSync(file, 'utf8') } catch { continue }
  if (!src.includes('disabled:text-')) continue
  const lines = src.split('\n')
  lines.forEach((line, i) => {
    if (/contrast-ok/.test(line) || (i > 0 && /contrast-ok/.test(lines[i - 1]))) return
    if (LIGHT_DIS_TEXT.test(line) && LIGHT_DIS_BG.test(line)) brandViolations.push(`${file}:${i + 1} light disabled:text on a light disabled:bg (use disabled:text-ink)`)
    // Dark text that stays dark when disabled looks enabled: disabled:text-ink needs a disabled:bg-* fill (or disabled:no-underline on a link) beside it (2026-12-15).
    if (/(?<![\w-])disabled:text-ink(?![\w-])/.test(line) && !/(?<![\w-])disabled:(?:hover:)?bg-|(?<![\w-])disabled:no-underline/.test(line)) brandViolations.push(`${file}:${i + 1} disabled:text-ink without a disabled:bg-* fill (dark text alone looks enabled; add disabled:bg-gray-200 disabled:cursor-not-allowed)`)
  })
}
// ---------- dark pages and dark <select> (2026-12-15, /sisu shipped dark and unreadable) ----------
// The sweep above SKIPS any file it judges dark-themed, so a whole page could be built dark and never be checked (/sisu was). So:
//   - a page root (`min-h-screen` + a dark bg) is only allowed in the files listed here; every other page is light with dark text
//   - a <select> with a dark fill is invisible: app/globals.css forces `select { color: #111827 !important }`, so text-white loses
// Real dark pages only. admin/sisu is a follow-up (converted in Sisu Phase 1/2); roof-measure is measure code, left alone.
const DARK_PAGE_ALLOWED = [/^app\/admin\/sisu\/layout\.tsx$/, /^app\/tools\/roof-measure\/page\.tsx$/]
const DARK_ROOT = /min-h-screen[^"'`]*\bbg-(?:gray|slate|zinc|neutral|stone)-(?:8|9)\d0\b|min-h-screen[^"'`]*\bbg-black\b|\bbg-(?:gray|slate|zinc|neutral|stone)-(?:8|9)\d0\b[^"'`]*min-h-screen/
const INLINE_DARK_BG = /\bbackground(?:Color|Image)?\s*:\s*['"`](?:linear-gradient|radial-gradient)?[^'"`]*(?:#[0-3][0-9a-fA-F]{5}\b|#[0-3][0-9a-fA-F]{2}\b)/
const DARK_FILL = /(?<![\w-])bg-(?:(?:gray|zinc|neutral|stone)-(?:6|7|8|9)\d0|slate-900|black)(?![\w-])/ // slate-900 counts: the globals.css white-text rule only covers `.bg-slate-900 select` / `select.bg-slate-950`
for (const file of listFiles()) {
  if (!/^app\//.test(file) || DARK_PAGE_ALLOWED.some((re) => re.test(file)) || /(^|\/)__tests__\//.test(file)) continue
  let src
  try { src = readFileSync(file, 'utf8') } catch { continue }
  const lines = src.split('\n')
  lines.forEach((line, i) => {
    if (/contrast-ok/.test(line) || (i > 0 && /contrast-ok/.test(lines[i - 1]))) return
    if (INLINE_DARK_BG.test(line)) brandViolations.push(`${file}:${i + 1} inline dark background (gradient or hex): text on it is judged light-theme; use classes on a light surface`)
    if (DARK_ROOT.test(line)) brandViolations.push(`${file}:${i + 1} dark page background (the app is light with dark text; use bg-surface-subtle / bg-white, or add the file to DARK_PAGE_ALLOWED with a reason)`)
  })
}
for (const file of listFiles()) {
  if (EXCLUDED_PATH.some(([re]) => re.test(file)) || /(^|\/)__tests__\//.test(file) || /roof-measure/.test(file)) continue
  let src
  try { src = readFileSync(file, 'utf8') } catch { continue }
  if (!src.includes('<select')) continue
  const lines = src.split('\n')
  lines.forEach((line, i) => {
    if (!line.includes('<select')) return
    // the tag's className: a literal in the next lines of the tag, or a `className={name}` resolved to `const name = '...'` in the file
    const tag = lines.slice(i, i + 12).join(' ').replace(/=>/g, '').split('>')[0]
    let cls = (tag.match(/className="([^"]*)"/) || [])[1] ?? ''
    const ref = tag.match(/className=\{(\w+)\}/)
    if (ref) cls += ' ' + ((src.match(new RegExp(`const ${ref[1]}\\s*=\\s*\\n?\\s*['"\`]([^'"\`]*)['"\`]`)) || [])[1] ?? '')
    if (DARK_FILL.test(cls) && !/contrast-ok/.test(line) && !(i > 0 && /contrast-ok/.test(lines[i - 1]))) brandViolations.push(`${file}:${i + 1} <select> with a dark fill: globals.css forces dark text on every select, so it shows an empty box (use bg-white text-ink)`)
  })
}
if (CHECK && brandViolations.length) {
  console.error(`contrast-sweep: ${brandViolations.length} contrast problem(s) (brand pairs below AA, inherited text colour):`)
  for (const v of brandViolations.slice(0, 40)) console.error(`  ${v}`)
  process.exit(1)
}

if (human.length) {
  console.error(`contrast-sweep: ${human.length} disabled control(s) a person must fix (the sweep will not guess):`)
  for (const h of human) console.error(`  ${h}`)
  console.error('  Fix by hand, or add `contrast-ok: reason` on the line.')
  if (CHECK) process.exit(1)
}
if (CHECK) {
  if (changed.length) {
    console.error(`contrast-sweep: ${tally.fix} light-gray text or faded disabled class(es) left on light surfaces in ${changed.length} file(s):`)
    for (const [f, n] of changed) console.error(`  ${f} (${n})`)
    console.error('Fix: node scripts/contrast-sweep.mjs   (use /* contrast-ok: reason */ for text on a photo or map)')
    process.exit(1)
  }
  console.log(`contrast-sweep: clean (${tally['dark-file'] + tally['dark-context']} dark-surface, ${tally.uncertain} uncertain, ${tally.disabled + tally.icon} disabled/icon matches skipped)`)
} else if (!REPORT) {
  console.log(`\ncontrast-sweep: fixed ${tally.fix} occurrence(s) in ${changed.length} file(s).`)
  // Keep the lint guard's exemption list (dark-themed files) in step with what this run found.
  const rc = '.eslintrc.json'
  const txt = readFileSync(rc, 'utf8')
  const list = ['scripts/contrast-sweep.mjs', ...skippedFiles.dark.filter(([, , , textN]) => textN > 0).map(([f]) => f), // only files with light TEXT matches: the lint warning is about text, not disabled opacity
    ...skippedFiles.path.filter(([f]) => f === 'components/Nav.tsx').map(([f]) => f)]
  const next = txt.replace(/("files": \[)"scripts\/contrast-sweep\.mjs"[^\]]*(\])/, `$1${list.map((f) => JSON.stringify(f)).join(', ')}$2`)
  if (next !== txt) { writeFileSync(rc, next); console.log(`contrast-sweep: updated the dark-file exemptions in ${rc} (${list.length - 1} files)`) }
}
