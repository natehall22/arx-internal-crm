/** @jest-environment node */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'

// Light-gray text on light surfaces comes back every time a builder copies an old class list. This fails with the file list;
// fix with `node scripts/contrast-sweep.mjs` (it is idempotent and skips dark surfaces, icons and PDFs; disabled states are fixed too).
test('no light-gray text classes left on light surfaces', () => {
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'contrast-sweep.mjs'), '--check'], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`${r.stderr}${r.stdout}`)
}, 60_000)

// The brand (olive) scale, measured from tailwind.config.ts: which tones may carry white text / sit as text on white.
import config from '../tailwind.config'

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
const brand = (config.theme?.extend?.colors as { brand: Record<string, string> }).brand

describe('brand tones (olive)', () => {
  it.each(['700', '800', '900'])('brand-%s carries white text and is readable as text on white (AA 4.5:1)', (k) => {
    expect(ratio(brand[k], '#ffffff')).toBeGreaterThanOrEqual(4.5)
  })
  it.each(['500', '600'])('brand-%s fails AA on white, so the sweep bans it as text and as a white-text fill', (k) => {
    expect(ratio(brand[k], '#ffffff')).toBeLessThan(4.5)
  })
  it('light text on a brand-700 fill: brand-100 passes, brand-200 does not', () => {
    expect(ratio(brand['100'], brand['700'])).toBeGreaterThanOrEqual(4.5)
    expect(ratio(brand['200'], brand['700'])).toBeLessThan(4.5)
  })
})


// Fixture tests: run the real script against a throwaway git repo so each rule is pinned (fix, keep, idempotent, check).
const SCRIPT = path.join(__dirname, '..', 'scripts', 'contrast-sweep.mjs')
function sweep(files: Record<string, string>, args: string[] = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-'))
  spawnSync('git', ['init', '-q'], { cwd: dir })
  fs.writeFileSync(path.join(dir, '.eslintrc.json'), '{"files": ["scripts/contrast-sweep.mjs"]}')
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, f), c)
  }
  const run = (a: string[]) => spawnSync(process.execPath, [SCRIPT, ...a], { cwd: dir, encoding: 'utf8' })
  const first = run(args)
  const read = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8')
  return { dir, first, run, read }
}
const tsx = (cls: string, tag = 'button') => `export const X = () => <${tag} className="${cls}">x</${tag}>\n`

describe('disabled rules (fixtures)', () => {
  it('solid dark fill + white text: opacity becomes the gray look, once', () => {
    const { run, read } = sweep({ 'app/a.tsx': tsx('bg-brand-700 text-white disabled:opacity-50') })
    expect(read('app/a.tsx')).toContain('disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400')
    expect(read('app/a.tsx')).not.toContain('opacity')
    const before = read('app/a.tsx')
    run([])
    expect(read('app/a.tsx')).toBe(before) // idempotent
    expect(run(['--check']).status).toBe(0)
  })
  it('--check fails on a faded disabled button and names the file', () => {
    const { run } = sweep({ 'app/a.tsx': tsx('bg-brand-700 text-white disabled:opacity-50') }, ['--check'])
    const r = run(['--check'])
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('app/a.tsx')
  })
  it('keeps an existing disabled:bg (no doubling) and replaces an existing light disabled:text-white', () => {
    const { read } = sweep({ 'app/a.tsx': tsx('bg-brand-700 text-white disabled:opacity-60 disabled:bg-gray-300 disabled:text-white') })
    const out = read('app/a.tsx')
    expect(out.match(/disabled:bg-/g)).toHaveLength(1)
    expect(out).toContain('disabled:bg-gray-300')
    expect(out).toContain('disabled:text-ink')
    expect(out).not.toContain('disabled:text-white')
  })
  it('gradient fill gets disabled:bg-none so the gray fill can show', () => {
    const { read } = sweep({ 'app/a.tsx': tsx('bg-gradient-to-r from-brand-700 to-brand-800 text-white disabled:opacity-50') })
    expect(read('app/a.tsx')).toContain('disabled:bg-none')
  })
  it('boxed control (border) gets bg + text + border; plain text button gets the fill + text', () => {
    const { read } = sweep({ 'app/a.tsx': tsx('rounded border border-gray-300 bg-white text-ink disabled:opacity-50'), 'app/b.tsx': tsx('text-orange-700 disabled:opacity-60') })
    expect(read('app/a.tsx')).toContain('disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300')
    expect(read('app/b.tsx')).toContain('disabled:bg-gray-200 disabled:text-ink disabled:cursor-not-allowed')
  })
  it('write mode output always passes --check', () => {
    const { run, dir } = sweep({ 'app/a.tsx': tsx('text-orange-700 disabled:opacity-60'), 'app/b.tsx': tsx('text-orange-700 underline disabled:opacity-60'), 'app/c.tsx': tsx('text-red-700 disabled:text-gray-400 disabled:opacity-50') })
    const r = run(['--check'])
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    void dir
  })
  it('light disabled text next to a light disabled fill fails --check', () => {
    const { run } = sweep({ 'app/a.tsx': tsx('bg-brand-700 text-white disabled:bg-gray-200 disabled:text-white') }, ['--check'])
    const r = run(['--check'])
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('light disabled:text')
  })
  it('a marked line (contrast-ok) and an svg icon are left alone', () => {
    const { read } = sweep({ 'app/a.tsx': '// contrast-ok: on a photo\n' + tsx('bg-brand-700 text-white disabled:opacity-50'), 'app/b.tsx': tsx('h-4 w-4 disabled:opacity-50', 'svg') })
    expect(read('app/a.tsx')).toContain('disabled:opacity-50')
    expect(read('app/b.tsx')).toContain('disabled:opacity-50')
  })
})

describe('inherited text colour (CHOICE_SPAN, globals.css)', () => {
  const box = (cls: string) => `export const X = () => <label className="flex"><input type="checkbox" /><span className="${cls}">Gutters</span></label>\n`
  it.each(['text-sm', 'text-ui-sm', 'text-2xl text-left', 'font-medium'])('a checkbox label span with only "%s" has no colour and fails', (cls) => {
    const { run } = sweep({ 'app/a.tsx': box(cls) })
    const r = run(['--check'])
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('no colour class')
  })
  it.each(['text-sm text-ink', 'text-gray-800', 'text-[#2c2c2a]', 'text-brand-800 font-medium', 'md:text-white'])('"%s" counts as a colour', (cls) => {
    const { run } = sweep({ 'app/a.tsx': box(cls) })
    expect(run(['--check']).status).toBe(0)
  })
  it('a prefers-color-scheme: dark block in globals.css fails', () => {
    const { run } = sweep({ 'app/globals.css': '@media (prefers-color-scheme: dark) { :root { --foreground: #ededed } }', 'app/a.tsx': tsx('text-ink') }, ['--check'])
    const r = run(['--check'])
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('prefers-color-scheme')
  })
})

describe('shared constants, inline styles, dark-base text (fixtures)', () => {
  it('a class constant combined elsewhere is not edited and fails --check', () => {
    const src = "const btn = 'rounded px-4 disabled:opacity-50'\nexport const A = () => <button className={`${btn} bg-green-800 text-white`}>x</button>\n"
    const { run, read } = sweep({ 'app/a.tsx': src })
    expect(read('app/a.tsx')).toBe(src)
    const r = run(['--check'])
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('const btn is combined elsewhere')
  })
  it('a standalone constant that is not combined is rewritten', () => {
    const { read } = sweep({ 'app/a.tsx': "const solo = 'rounded bg-brand-700 text-white disabled:opacity-50'\nexport const A = () => <button className={solo}>x</button>\n" })
    expect(read('app/a.tsx')).toContain('disabled:bg-gray-200')
  })
  it('an inline background on a disabled control fails --check; a conditional style or contrast-ok passes', () => {
    const bad = `export const A = ({ d }: { d: boolean }) => <button disabled={d} className="rounded px-3" style={{ background: '#c9a227', color: '#2c2c2a' }}>x</button>\n`
    const ok1 = `export const A = ({ d }: { d: boolean }) => <button disabled={d} className="rounded px-3" style={d ? undefined : { background: '#c9a227' }}>x</button>\n`
    const ok2 = `export const A = ({ d }: { d: boolean }) => <button disabled={d} className="rounded px-3"\n /* contrast-ok: thumbnail */\n style={{ background: '#eee' }}>x</button>\n`
    expect(sweep({ 'app/a.tsx': bad }, ['--check']).run(['--check']).status).toBe(1)
    expect(sweep({ 'app/a.tsx': ok1 }, ['--check']).run(['--check']).status).toBe(0)
    expect(sweep({ 'app/a.tsx': ok2 }, ['--check']).run(['--check']).status).toBe(0)
  })
  it('an unboxed control whose text is already dark gets the gray fill (never a strikethrough); an underlined link loses the underline', () => {
    const pad = sweep({ 'app/a.tsx': tsx('rounded-lg px-3 text-[#57574f] disabled:opacity-60') })
    const out = pad.read('app/a.tsx')
    expect(out).toContain('disabled:bg-gray-200 disabled:text-ink disabled:cursor-not-allowed')
    expect(out).not.toContain('line-through')
    const link = sweep({ 'app/b.tsx': tsx('text-[#2c2c2a] underline disabled:opacity-60') }).read('app/b.tsx')
    expect(link).toContain('disabled:no-underline')
    expect(link).not.toContain('disabled:bg-')
    const again = pad.read('app/a.tsx')
    pad.run([])
    expect(pad.read('app/a.tsx')).toBe(again)
  })
  it('disabled:text-ink with no disabled:bg-* fails --check (dark text alone looks enabled)', () => {
    const bad = sweep({ 'app/a.tsx': tsx('text-ink disabled:text-ink') }, ['--check']).run(['--check'])
    expect(bad.status).toBe(1)
    expect(bad.stderr).toContain('without a disabled:bg-*')
    const ok = sweep({ 'app/a.tsx': tsx('text-ink disabled:bg-gray-200 disabled:text-ink') }, ['--check']).run(['--check'])
    expect(ok.status).toBe(0)
  })
  it('disabled:line-through fails --check', () => {
    const r = sweep({ 'app/a.tsx': tsx('text-ink disabled:line-through') }, ['--check']).run(['--check'])
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('disabled:line-through')
  })
  it('an unboxed coloured link gets gray text; the retrofit adds the gray fill to an existing text-only rule once', () => {
    expect(sweep({ 'app/a.tsx': tsx('text-orange-700 disabled:opacity-60') }).read('app/a.tsx')).toContain('disabled:text-ink')
    const { read, run } = sweep({ 'app/a.tsx': tsx('text-gray-700 disabled:text-ink') })
    expect(read('app/a.tsx')).toContain('disabled:bg-gray-200')
    const once = read('app/a.tsx')
    run([])
    expect(read('app/a.tsx')).toBe(once)
  })
})

