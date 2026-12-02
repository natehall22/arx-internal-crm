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
const GROUPS = {
  radius: [/(?<![\w-])rounded(?:-(?:sm|md|lg|xl|2xl|3xl))?(?![\w-])/g],
  shadow: [/(?<![\w-])shadow(?:-(?:md|xl|2xl|inner))?(?![\w-])/g],
  h1: [/<h1(?![\w-])/g],
  back: [/←/g, /&larr;/g],
}

// Groups that need two things on the same line count the line once.
const LINE_RULES = {
  // A resting solid fill (a `hover:`/`disabled:` variant alone does not count) with white text on the same line.
  solid: (line) => (/(?<![\w:-])bg-(?:indigo|blue|green|gray|slate|emerald)-(?:600|700|800|900)(?![\d])/.test(line) && /text-white/.test(line) ? 1 : 0),
  pill: (line) => (/rounded-full/.test(line) && /bg-[a-z]+-(?:50|100|200)(?![\d])/.test(line) ? 1 : 0),
  card: (line) => (/<div/.test(line) && /bg-white/.test(line) && /rounded-/.test(line) && /(?<![\w-])border(?![\w-])/.test(line) ? 1 : 0),
}

const GROUP_NAMES = [...Object.keys(GROUPS), ...Object.keys(LINE_RULES)]

/** Count of each group on one line of source. A `ui-ok` comment on the line opts the whole line out. */
function countLine(line) {
  const out = {}
  if (/ui-ok\b/.test(line)) return out
  for (const [g, patterns] of Object.entries(GROUPS)) {
    let n = 0
    for (const re of patterns) n += (line.match(re) || []).length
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
    '^app/sisu/IncentivesClient\\.tsx$',
    '(^|/)__tests__/',
    '\\.(test|spec)\\.tsx$',
  ].join('|'),
)

module.exports = { GROUPS, LINE_RULES, GROUP_NAMES, countLine, INCLUDE, EXCLUDE }
