/**
 * Gate: only lib/ai/providers/ talks to an AI provider. Every other AI call goes through the AI door (lib/ai/door.ts),
 * which checks the switches, permissions and spend limits and writes the audit row. The roof-measure route stays outside
 * the door on purpose (owner rule: the roof measuring tool does not change) and is allowed BY NAME.
 */
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'

const ROOT = join(__dirname, '..', '..')
const SCAN_DIRS = ['app', 'lib', 'components', 'hooks', 'scripts', 'supabase/functions', 'middleware.ts']
const PROVIDER_DIR = 'lib/ai/providers/'

/** Allowed by name. */
const ALLOWED = new Set(['app/api/ai/detect-roof/route.ts'])
/**
 * Being deleted on branch chore/delete-estimates-tool (the old estimates tool). Tolerated only while the file exists;
 * once that branch merges this list should be emptied. A file here is never a place to add AI code.
 */
const LEAVING = new Set(['app/api/ai/scope/route.ts', 'app/api/ai/sanity-check/route.ts'])
/** After this day the tolerance is over: the files must be gone (the test below fails while they exist). */
const LEAVING_UNTIL = '2026-12-09'

const OPENAI_IMPORT = /(?:from\s+['"]openai(?:\/[^'"]*)?['"]|require\(\s*['"]openai(?:\/[^'"]*)?['"]\s*\)|import\(\s*['"]openai(?:\/[^'"]*)?['"]\s*\))/
const OPENAI_HOST = /api\.openai\.com/i

function walk(rel: string, out: string[]): void {
  const abs = join(ROOT, rel)
  let st
  try {
    st = statSync(abs)
  } catch {
    return
  }
  if (st.isFile()) {
    if (/\.(ts|tsx|js|mjs|cjs)$/.test(rel)) out.push(rel)
    return
  }
  for (const name of readdirSync(abs)) {
    if (name === 'node_modules' || name === '.next' || name === '__tests__' || name === '__snapshots__') continue
    walk(join(rel, name), out)
  }
}

export function findProviderCallsOutsideDoor(files: Array<{ path: string; text: string }>): string[] {
  const bad: string[] = []
  for (const f of files) {
    const p = f.path.split('\\').join('/')
    if (p.startsWith(PROVIDER_DIR) || ALLOWED.has(p) || LEAVING.has(p)) continue
    if (/\.test\.(ts|tsx)$/.test(p)) continue
    if (OPENAI_IMPORT.test(f.text)) bad.push(`${p}: imports the OpenAI SDK`)
    if (OPENAI_HOST.test(f.text)) bad.push(`${p}: calls api.openai.com`)
  }
  return bad
}

describe('AI door gate', () => {
  it('no file outside lib/ai/providers/ imports OpenAI or calls api.openai.com (detect-roof allowed by name)', () => {
    const paths: string[] = []
    for (const d of SCAN_DIRS) walk(d, paths)
    const files = paths.map((p) => ({ path: relative(ROOT, join(ROOT, p)), text: readFileSync(join(ROOT, p), 'utf8') }))
    expect(files.length).toBeGreaterThan(100)
    expect(findProviderCallsOutsideDoor(files)).toEqual([])
  })

  it('the tolerated old routes are gone by their deadline (an expiring exception, deliberately date-based)', () => {
    const today = new Date().toISOString().slice(0, 10)
    const stillThere = Array.from(LEAVING).filter((p) => {
      try {
        return statSync(join(ROOT, p)).isFile()
      } catch {
        return false
      }
    })
    if (today > LEAVING_UNTIL) expect(stillThere).toEqual([])
    else expect(stillThere.every((p) => LEAVING.has(p))).toBe(true)
  })

  it('the OpenAI provider file really is the one that calls it (the scan is not blind)', () => {
    const text = readFileSync(join(ROOT, 'lib/ai/providers/openai.ts'), 'utf8')
    expect(OPENAI_HOST.test(text)).toBe(true)
  })

  it('catches an SDK import, a dynamic import, a require and a raw fetch', () => {
    const bad = findProviderCallsOutsideDoor([
      { path: 'app/api/x/route.ts', text: "import OpenAI from 'openai'" },
      { path: 'lib/y.ts', text: "const m = await import('openai')" },
      { path: 'lib/z.ts', text: "const O = require('openai')" },
      { path: 'components/w.tsx', text: "fetch('https://api.openai.com/v1/chat/completions')" },
      { path: 'lib/ai/providers/openai.ts', text: "fetch('https://api.openai.com/v1')" },
      { path: 'app/api/ai/detect-roof/route.ts', text: "import OpenAI from 'openai'" },
      { path: 'lib/ai/notes.ts', text: "import { x } from 'openai-helper'" },
    ])
    expect(bad).toEqual([
      'app/api/x/route.ts: imports the OpenAI SDK',
      'lib/y.ts: imports the OpenAI SDK',
      'lib/z.ts: imports the OpenAI SDK',
      'components/w.tsx: calls api.openai.com',
    ])
  })
})
