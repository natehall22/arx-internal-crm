// The ONE definition of what counts as an "off-kit" UI style. Read by scripts/ui-ratchet.mjs (the gate), the ESLint
// warning in .eslintrc.json (same regexes, kept in sync by lib/__tests__/ui-ratchet.test.ts) and that test's fixtures.
// CommonJS so jest and the .mjs gate can both require it. Opt out one line with a `ui-ok: <why>` comment on it.
//
// What each group means (design: design-crm-layout-system.md §4):
//   radius  any corner radius but rounded-ui / rounded-full / rounded-none (one radius for cards, buttons, inputs, tiles)
//   shadow  any shadow but shadow-sm (cards) and shadow-lg (dialogs, popovers)
//   h1      a hand-made page title (use PageHeader)
//   solid   a hand-made solid button: white text on a solid indigo/blue/green/gray fill (use Button / ACTION_COLORS)
//   pill    a hand-made status pill (use StatusPill / Badge)
//   back    a hand-written "← ..." back link (use BackLink / PageHeader back)
//   card    a hand-made white bordered rounded box (use Card)
// Radius / shadow count only inside quoted strings that read as class lists (prose such as "rounded up" and comments never count),
// and they count directional (rounded-t-lg, rounded-tl) and arbitrary (rounded-[10px], shadow-[0_1px_2px]) forms too.
const CLASSY = /(?:^|\s)(?:flex|grid|block|border|inline(?:-\w+)?|hidden|relative|absolute|fixed|sticky|(?:[a-z0-9-]+:)*(?:p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|gap|space-[xy]|w|h|bg|text|border|min-h|min-w|max-w|max-h|items|justify|font|overflow|inset|top|bottom|left|right)-[\w\[\]\/.%()-]+)(?=\s|$)/
const RADIUS = /(?<![\w-])rounded(?:-(?:t|b|l|r|s|e|tl|tr|bl|br|ss|se|es|ee))?(?:-(?:sm|md|lg|xl|2xl|3xl|\[[^\]\s]+\]))?(?![\w-])/g
const SHADOW = /(?<![\w-])shadow(?:-(?:md|xl|2xl|inner|\[[^\]\s]+\]))?(?![\w-])/g

/** The quoted strings on a line that look like class lists. A comment line has none. */
function classStrings(line) {
  const t = line.trim()
  if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('{/*')) return []
  const out = []
  for (const m of line.matchAll(/"([^"]*)"|'([^']*)'|`([^`]*)`/g)) {
    const str = m[1] ?? m[2] ?? m[3] ?? ''
    const toks = str.trim().split(/\s+/)
    const classLike = toks.every((x) => /^[a-z0-9:!\[\]\/._%()#,-]+$/.test(x)) && toks.some((x) => x.includes('-'))
    if (CLASSY.test(str) || classLike || /^(?:rounded|shadow)$/.test(str.trim())) out.push(str)
  }
  return out
}
function inClasses(line, re) {
  let n = 0
  for (const str of classStrings(line)) n += (str.match(re) || []).length
  return n
}

const GROUPS = {
  radius: [(line) => inClasses(line, RADIUS)],
  shadow: [(line) => inClasses(line, SHADOW)],
  h1: [(line) => (line.match(/<h1(?![\w-])/g) || []).length],
  // A hand-written "← Customers" back link: not a pager or keyboard hint ("← →"), not a button ("← Week before"), not a comment.
  back: [(line) => (/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line) || /→|&rarr;|<button|onClick/.test(line) ? 0 : (line.match(/(?:←|&larr;)\s*[A-Z]/g) || []).length)],
}

// Groups that need two things on the same line count the line once.
const LINE_RULES = {
  // A resting solid fill (a `hover:`/`disabled:` variant alone does not count) with white text on the same line.
  solid: (line) => (/(?<![\w:-])bg-(?:indigo|blue|green|gray|slate|emerald)-(?:600|700|800|900)(?![\d])/.test(line) && /text-white/.test(line) ? 1 : 0),
  pill: (line) => (/rounded-full/.test(line) && /(?<![\w:-])bg-[a-z]+-(?:50|100|200)(?![\d])/.test(line) ? 1 : 0),
  card: (line) => (/<div/.test(line) && /bg-white/.test(line) && /rounded-/.test(line) && /(?<![\w-])border(?![\w-])/.test(line) ? 1 : 0),
}

const GROUP_NAMES = [...Object.keys(GROUPS), ...Object.keys(LINE_RULES)]

/** Count of each group on one line of source. A `ui-ok` comment on the line opts the whole line out. */
function countLine(line) {
  const out = {}
  if (/ui-ok\b/.test(line)) return out
  for (const [g, patterns] of Object.entries(GROUPS)) {
    let n = 0
    for (const fn of patterns) n += fn(line)
    if (n) out[g] = n
  }
  for (const [g, fn] of Object.entries(LINE_RULES)) {
    const n = fn(line)
    if (n) out[g] = n
  }
  return out
}

// Product screens only. Left out on purpose: the kit itself, PDFs, the canvass app (dark/field UI with its own rules),
// pages that carry the COMPANY's brand to a customer / crew (they are not the CRM's look), the dark Sisu hub, tests.
const INCLUDE = /^(app|components)\/.*\.tsx$/
const EXCLUDE = new RegExp(
  [
    '^components/ui/',
    '^components/BackLink\\.tsx$',
    'PDF',
    '(^|/)pdf/',
    '^app/\\(canvass-app\\)/',
    '^app/(crew|portal|pay|q|s|m|po|sign|r|dev-harness)(/|$)',
    '^app/contracts/sign',
    '^app/change-orders/sign',
    '^components/portal/',
    '^app/sisu/IncentivesClient\\.tsx$', // light since 2026-12-15 but ~25 off-kit cards/pills/shadows; exempt until KR-87
    '(^|/)__tests__/',
    '\\.(test|spec)\\.tsx$',
  ].join('|'),
)

module.exports = { GROUPS, LINE_RULES, GROUP_NAMES, countLine, INCLUDE, EXCLUDE }
