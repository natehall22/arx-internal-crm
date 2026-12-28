/** @jest-environment node */
/**
 * The online gate: scripts/ci-required-checks.txt (what main waits for), scripts/ci-verified.mjs (reads GitHub) and
 * .githooks/pre-push (who may push to main) must agree with .github/workflows/ci.yml, or a commit could reach main having skipped a gate.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = process.cwd()
const SCRIPT = path.join(ROOT, 'scripts/ci-verified.mjs')
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const required = read('scripts/ci-required-checks.txt').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))

type Run = { id: number; name: string; status: string; conclusion: string | null; app: { slug: string } }
const run = (id: number, name: string, conclusion: string | null = 'success', status = 'completed', slug = 'github-actions'): Run => ({ id, name, status, conclusion, app: { slug } })

function failing(runs: Run[], statuses: Array<{ id: number; context: string; state: string }> = [], req = ['a', 'b']): string[] {
  const code = `
    import { failingChecks } from ${JSON.stringify(SCRIPT)}
    process.stdout.write(JSON.stringify(failingChecks(JSON.parse(process.env.REQ), JSON.parse(process.env.RUNS), JSON.parse(process.env.STAT))))
  `
  return JSON.parse(execFileSync('node', ['--input-type=module', '-e', code], {
    env: { ...process.env, REQ: JSON.stringify(req), RUNS: JSON.stringify(runs), STAT: JSON.stringify(statuses) }, encoding: 'utf8',
  }))
}

describe('ci-verified: which commits are green', () => {
  it('passes only when every required check completed with success', () => {
    expect(failing([run(1, 'a'), run(2, 'b')])).toEqual([])
  })
  it('a missing, running, failed, cancelled or skipped required check blocks', () => {
    expect(failing([run(1, 'a')])).toEqual(['b: no run on this commit'])
    expect(failing([run(1, 'a'), run(2, 'b', null, 'in_progress')])).toEqual(['b: still in_progress'])
    expect(failing([run(1, 'a'), run(2, 'b', 'failure')])).toEqual(['b: failure'])
    expect(failing([run(1, 'a'), run(2, 'b', 'cancelled')])).toEqual(['b: cancelled'])
    expect(failing([run(1, 'a'), run(2, 'b', 'skipped')])).toEqual(['b: skipped'])
  })
  it('a re-run decides: the newest run of a name is the verdict', () => {
    expect(failing([run(1, 'a'), run(2, 'b', 'failure'), run(9, 'b', 'success')])).toEqual([])
    expect(failing([run(1, 'a'), run(2, 'b', 'success'), run(9, 'b', 'failure')])).toEqual(['b: failure'])
  })
  it('a check posted by anything other than GitHub Actions does not count', () => {
    expect(failing([run(1, 'a'), run(2, 'b', 'success', 'completed', 'some-other-app')])).toEqual(['b: no run on this commit'])
  })
  it('an extra failing check or commit status also blocks; a green one does not', () => {
    expect(failing([run(1, 'a'), run(2, 'b'), run(3, 'extra', 'failure')])).toEqual(['extra: failure'])
    expect(failing([run(1, 'a'), run(2, 'b')], [{ id: 1, context: 'ci/x', state: 'failure' }])).toEqual(['status ci/x: failure'])
    expect(failing([run(1, 'a'), run(2, 'b')], [{ id: 1, context: 'ci/x', state: 'failure' }, { id: 2, context: 'ci/x', state: 'success' }])).toEqual([])
  })
})

function node(code: string, env: Record<string, string>): string {
  return execFileSync('node', ['--input-type=module', '-e', code], { env: { ...process.env, ...env }, encoding: 'utf8' })
}

describe('a later affected-only run on the same sha does not erase a green full run', () => {
  const skipped = (id: number, name: string) => run(id, name, 'skipped')
  it('judges a required name on the newest run that is not skipped, in both orders', () => {
    expect(failing([run(1, 'a'), run(2, 'b'), skipped(9, 'b')])).toEqual([]) // full run first, affected run (skipped) after
    expect(failing([run(1, 'a'), skipped(1, 'b'), run(9, 'b')])).toEqual([]) // skipped first, full run after
    expect(failing([run(1, 'a'), run(5, 'b', 'failure'), skipped(9, 'b')])).toEqual(['b: failure'])
  })
  it('only skipped runs, or no runs, is still a problem', () => {
    expect(failing([run(1, 'a'), skipped(2, 'b'), skipped(3, 'b')])).toEqual(['b: skipped'])
    expect(failing([run(1, 'a')])).toEqual(['b: no run on this commit'])
  })
  it('the literal name of a skipped matrix job never blocks', () => {
    expect(failing([run(1, 'a'), run(2, 'b'), run(3, 'phone suite ${{ matrix.shard }}/4', 'cancelled'), skipped(4, 'phone suite ${{ matrix.shard }}/4')])).toEqual([])
  })
})

describe('warnings and the list union', () => {
  it('warns on a pass after a failed attempt, and on retried flaky tests (not on ordinary annotations)', () => {
    const runs = [run(1, 'a', 'failure'), run(5, 'a'), run(2, 'b'), run(3, 'c')]
    const out = JSON.parse(node(`import { warningsFor } from ${JSON.stringify(SCRIPT)}
      process.stdout.write(JSON.stringify(warningsFor(['a','b','c'], JSON.parse(process.env.RUNS), { 2: 3 })))`, { RUNS: JSON.stringify(runs) }))
    expect(out).toEqual([expect.stringContaining('a: green only on a re-run'), expect.stringContaining('b: green with 3 flaky test')])
  })
  it('only annotations titled like playwright-flaky.mjs count, and the check-run query lists every attempt', () => {
    const src = read('scripts/ci-verified.mjs')
    expect(src).toContain("FLAKY_ANNOTATION_TITLE = 'Flaky test'")
    expect(read('scripts/playwright-flaky.mjs')).toContain('title=Flaky test::')
    expect(src).toContain('check-runs?per_page=100&filter=all')
  })
  it('the required list is the UNION of the local and origin/main lists (a commit cannot drop a check)', () => {
    const out = JSON.parse(node(`import { unionLists } from ${JSON.stringify(SCRIPT)}
      process.stdout.write(JSON.stringify(unionLists(['a','b'], ['b','c'])))`, {}))
    expect(out).toEqual(['a', 'b', 'c'])
    expect(read('scripts/ci-verified.mjs')).toContain("origin/main:scripts/ci-required-checks.txt")
  })
  it('flaky Playwright tests are found in a JSON report', () => {
    const report = { suites: [{ file: 'e2e/a.spec.ts', suites: [{ specs: [{ title: 'x', file: 'e2e/a.spec.ts', tests: [{ projectName: 'pixel-7', status: 'flaky', results: [{}, {}] }, { projectName: 'iphone-se', status: 'expected', results: [{}] }] }] }] }] }
    const out = JSON.parse(node(`import { flakyTests } from ${JSON.stringify(path.join(ROOT, 'scripts/playwright-flaky.mjs'))}
      process.stdout.write(JSON.stringify(flakyTests(JSON.parse(process.env.R))))`, { R: JSON.stringify(report) }))
    expect(out).toEqual([{ title: 'x', file: 'e2e/a.spec.ts', project: 'pixel-7', retries: 1 }])
  })
})

describe('a check can be renamed or removed only after the ruleset stops requiring it', () => {
  const eff = (local: string[], remote: string[], live: string[] | null) =>
    JSON.parse(node(`import { effectiveRequired } from ${JSON.stringify(SCRIPT)}
      process.stdout.write(JSON.stringify(effectiveRequired(JSON.parse(process.env.L), JSON.parse(process.env.R), JSON.parse(process.env.V))))`,
    { L: JSON.stringify(local), R: JSON.stringify(remote), V: JSON.stringify(live) }))
  it('a name dropped from the pushed list stays required while the live ruleset still requires it', () => {
    expect(eff(['a', 'c'], ['a', 'b'], ['a', 'b', 'c'])).toEqual(['a', 'c', 'b'])
  })
  it('it leaves once the ruleset requires the whole pushed list and no longer requires it', () => {
    expect(eff(['a', 'c'], ['a', 'b'], ['a', 'c'])).toEqual(['a', 'c'])
  })
  it('a stale or partial ruleset (it lacks a name of the pushed list) lets nothing go', () => {
    expect(eff(['a', 'c'], ['a', 'b'], ['a'])).toEqual(['a', 'c', 'b'])
    expect(eff(['a', 'c'], ['a', 'b'], [])).toEqual(['a', 'c', 'b'])
  })
  it('with no readable ruleset nothing is ever dropped (fail closed)', () => {
    expect(eff(['a'], ['a', 'b'], null)).toEqual(['a', 'b'])
  })
  it('names on main that the live ruleset lacks are reported as stale', () => {
    const out = (live: string[] | null) => JSON.parse(node(`import { staleRulesetNames } from ${JSON.stringify(SCRIPT)}
      process.stdout.write(JSON.stringify(staleRulesetNames(['a','b'], JSON.parse(process.env.V))))`, { V: JSON.stringify(live) }))
    expect(out(['a'])).toEqual(['b'])
    expect(out(['a', 'b'])).toEqual([])
    expect(out(null)).toEqual(['a', 'b'])
    expect(read('scripts/ci-verified.mjs')).toContain('apply-main-ruleset.sh --apply')
  })
  it('a name only in the pushed list is required (a commit cannot skip its own new check)', () => {
    expect(eff(['a', 'n'], ['a'], ['a'])).toEqual(['a', 'n'])
  })
})

describe('main ruleset', () => {
  it('the generated ruleset lists every required check, blocks deletion / force push, and has no bypass', () => {
    const out = JSON.parse(execFileSync('bash', ['scripts/apply-main-ruleset.sh'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))
    const types = out.rules.map((r: { type: string }) => r.type)
    expect(types).toEqual(expect.arrayContaining(['deletion', 'non_fast_forward', 'required_linear_history', 'required_status_checks']))
    expect(out.bypass_actors).toEqual([])
    expect(out.enforcement).toBe('active')
    const ctx = out.rules.find((r: { type: string }) => r.type === 'required_status_checks').parameters.required_status_checks.map((c: { context: string }) => c.context)
    expect(ctx).toEqual(required)
    const doc = read('docs/ci-main-ruleset.md')
    // Adding a check without updating the docs' list (and its re-apply instruction) fails here.
    for (const name of required) {
      if (!doc.includes(`"context": "${name}"`)) throw new Error(`docs/ci-main-ruleset.md must list "${name}" (and the owner must re-run apply-main-ruleset.sh --apply)`)
    }
    expect(doc).toContain('Adding or renaming a check: re-run `bash scripts/apply-main-ruleset.sh --apply`')
  })
})

describe('the iPhone app build never blocks main', () => {
  it('red or cancelled is ignored; any other red extra check still blocks', () => {
    const problems = (name: string, conclusion: string) => JSON.parse(node(`import { failingChecks } from ${JSON.stringify(SCRIPT)}
      process.stdout.write(JSON.stringify(failingChecks([], JSON.parse(process.env.R), [])))`,
    { R: JSON.stringify([{ id: 1, name, status: 'completed', conclusion, app: { slug: 'github-actions' } }]) }))
    // The name in the workflow is the name the check reports under.
    const job = /^    name: (.+)$/m.exec(read('.github/workflows/ios-build.yml'))![1]
    for (const c of ['failure', 'cancelled', 'timed_out']) expect(problems(job, c)).toEqual([])
    expect(problems('something new', 'failure')).toEqual(['something new: failure'])
    expect(required).not.toContain(job)
  })
})

describe('required list vs .github/workflows/ci.yml', () => {
  const ci = read('.github/workflows/ci.yml')
  const ADVISORY = ['phone plan', 'phone affected']
  it('every required name is a job the workflow really has', () => {
    for (const name of required) {
      const m = /^phone suite (\d)\/4$/.exec(name)
      if (m) {
        expect(ci).toContain('name: phone suite ${{ matrix.shard }}/4')
        expect(ci).toMatch(/shard: \[1, 2, 3, 4\]/)
        expect(ci).toContain('--shard=${{ matrix.shard }}/4')
      } else if (ci.includes(`- gate: ${name}\n`)) {
        // a matrix gate
      } else {
        expect(ci).toMatch(new RegExp(`^    name: ${name}$`, 'm'))
      }
    }
  })
  it('every gate and job in the workflow is required (a new job cannot be skipped by main)', () => {
    const gates = Array.from(ci.matchAll(/^\s+- gate: (.+)$/gm)).map((m) => m[1].trim())
    for (const g of gates) expect(required).toContain(g)
    const jobNames = Array.from(ci.matchAll(/^    name: ([^$\n]+)$/gm)).map((m) => m[1].trim())
    // phone plan / phone affected only route and pre-check the phone suite; they are skipped on a ship run, so requiring them would block main.
    for (const j of jobNames.filter((n) => !ADVISORY.includes(n))) expect(required).toContain(j)
    for (const a of ADVISORY) { expect(required).not.toContain(a); expect(jobNames).toContain(a) }
    expect(required).toEqual(expect.arrayContaining(['phone suite 1/4', 'phone suite 2/4', 'phone suite 3/4', 'phone suite 4/4', 'phone build']))
  })
  it('every gate in scripts/gates.sh that CI can run has a CI job', () => {
    const sh = read('scripts/gates.sh')
    for (const name of ['hardcode ratchet', 'ui ratchet', 'roofing words', 'org scope', 'jest', 'typescript', 'lint', 'build']) {
      expect(sh).toContain(`"${name}"`)
      expect(required).toContain(name)
    }
  })
  it('only the two dependency-free ratchets skip npm install (roofing words needs typescript)', () => {
    const skips = Array.from(ci.matchAll(/if: matrix\.gate != 'hardcode ratchet'([^\n]*)/g)).map((m) => m[1])
    expect(skips.length).toBeGreaterThan(0)
    for (const rest of skips) expect(rest.trim()).toBe("&& matrix.gate != 'ui ratchet'")
  })
  it('the money suite creates the database superuser as postgres (CI runs as a non-root user whose initdb default is not postgres)', () => {
    expect(read('scripts/test-money.sh')).toContain('initdb -D $WORK/data -A trust -U postgres')
  })
  it('CI runs on every branch push except main (main takes a sha already proved on its branch), not on pull_request (a PR run tests a merge commit, not the commit that reaches main)', () => {
    expect(ci).toMatch(/^on:\n {2}push:\n {4}branches: \['\*\*', '!main'\]/m)
    expect(ci).not.toMatch(/^ {2}pull_request:/m)
  })
  it('the full phone suite exists only on a ship branch, a manual run or a shared-UI change; the affected job can never carry a required name', () => {
    // required phone checks sit behind phone-plan's mode == 'full'; the affected job behind mode == 'affected'
    expect(ci).toMatch(/phone-build:\n {4}name: phone build\n {4}needs: phone-plan\n {4}if: needs\.phone-plan\.outputs\.mode == 'full'/)
    expect(ci).toMatch(/phone-suite:\n {4}name: phone suite \$\{\{ matrix\.shard \}\}\/4\n {4}needs: phone-build/)
    expect(ci).toMatch(/phone-affected:\n {4}name: phone affected\n {4}needs: phone-plan\n {4}if: needs\.phone-plan\.outputs\.mode == 'affected'/)
    expect(ci).toContain('[[ "$REF_NAME" == ship/* ]]')
    expect(ci).toMatch(/workflow_dispatch:\n {4}inputs:\n {6}full:/)
    expect(required.filter((n) => /affected|plan/.test(n))).toEqual([])
  })
  it('a red or flaky advisory check does not block a sha whose full suite is green', () => {
    expect(failing([run(1, 'a'), run(2, 'b'), run(3, 'phone affected', 'failure'), run(4, 'phone plan', 'cancelled')])).toEqual([])
    expect(failing([run(1, 'a'), run(2, 'b'), run(3, 'other', 'failure')])).toEqual(['other: failure'])
  })
  it('the phone suite runs against a production build with the harness flag only on those jobs', () => {
    expect(ci).toContain('PHONE_SERVER: start')
    expect(ci).toContain('retention-days: 3')
    expect(read('playwright.config.ts')).toContain('fullyParallel: true')
    expect(ci).toContain('scripts/playwright-flaky.mjs')
    expect(ci).toContain('NEXT_PUBLIC_SUPABASE_URL: http://127.0.0.1:9')
    expect(ci.split('\n').filter((l) => !l.trim().startsWith('#') && l.includes('ENABLE_DEV_HARNESS'))).toEqual([]) // set by playwright.config.ts for `next start`, never in a workflow env a deploy could copy
    expect(read('playwright.config.ts')).toContain('ENABLE_DEV_HARNESS=1')
  })
})

describe('scripts/ship-check.sh', () => {
  function ship(green: boolean, extraRuns: Array<Record<string, unknown>> = []) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-'))
    const sh = (cmd: string) => execFileSync('bash', ['-c', cmd], { cwd: dir, encoding: 'utf8' })
    sh('git init -q && git config user.email a@b.c && git config user.name t && git commit -q --allow-empty -m x')
    const sha = sh('git rev-parse HEAD').trim()
    fs.mkdirSync(path.join(dir, 'scripts'))
    fs.copyFileSync(SCRIPT, path.join(dir, 'scripts/ci-verified.mjs'))
    fs.copyFileSync(path.join(ROOT, 'scripts/ship-check.sh'), path.join(dir, 'scripts/ship-check.sh'))
    fs.writeFileSync(path.join(dir, 'scripts/ci-required-checks.txt'), 'jest\nphone build\nphone suite 1/4\n')
    const ok = (id: number, name: string) => ({ id, name, status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } })
    const runs = [ok(1, 'jest'), ...(green ? [ok(2, 'phone build'), ok(3, 'phone suite 1/4')] : [ok(4, 'phone affected')]), ...extraRuns]
    fs.writeFileSync(path.join(dir, 'runs.txt'), runs.map((r) => JSON.stringify(r)).join('\n') + '\n')
    fs.mkdirSync(path.join(dir, 'bin'))
    fs.writeFileSync(path.join(dir, 'bin/gh'), `#!/bin/sh\ncase "$*" in\n  --version) echo gh;;\n  *check-runs*) cat "${dir}/runs.txt";;\n  *statuses*) ;;\nesac\n`, { mode: 0o755 })
    const res = spawnSync('bash', ['scripts/ship-check.sh', sha], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${path.join(dir, 'bin')}:${path.dirname(process.execPath)}:/usr/bin:/bin` } })
    fs.rmSync(dir, { recursive: true, force: true })
    return { status: res.status, err: res.stderr }
  }
  it('passes only with the full phone suite green on the sha', () => {
    const r = ship(true)
    expect({ status: r.status }).toEqual({ status: 0 })
    expect(r.err).toContain('git push origin')
  })
  it('an affected-only run (a green "phone affected", no phone suite) is refused, and says how to start the full suite', () => {
    const r = ship(false)
    expect(r.status).toBe(1)
    expect(r.err).toContain('phone suite 1/4: no run on this commit')
    expect(r.err).toContain('refs/heads/ship/')
  })
  it('an unknown ref is an error', () => {
    const r = spawnSync('bash', ['scripts/ship-check.sh', 'no-such-ref-xyz'], { cwd: ROOT, encoding: 'utf8' })
    expect(r.status).toBe(2)
  })
})

describe('.githooks/pre-push', () => {
  // A throwaway repo with a fake `gh` that answers from a file, so the hook runs for real.
  function hook(opts: { remoteRef: string; stamp?: boolean; ghMode?: 'green' | 'red' | 'missing' | 'rerun'; scriptPresent?: boolean; zero?: boolean; origin?: 'none' | 'empty' | 'withVerifier'; ship?: boolean }): { status: number; err: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prepush-'))
    const sh = (cmd: string) => execFileSync('bash', ['-c', cmd], { cwd: dir, encoding: 'utf8' })
    sh('git init -q && git config user.email a@b.c && git config user.name t && git commit -q --allow-empty -m x')
    const sha = sh('git rev-parse HEAD').trim()
    fs.mkdirSync(path.join(dir, 'scripts'))
    if (opts.scriptPresent !== false) {
      fs.copyFileSync(SCRIPT, path.join(dir, 'scripts/ci-verified.mjs'))
      fs.writeFileSync(path.join(dir, 'scripts/ci-required-checks.txt'), 'a\nb\n')
    }
    const origin = opts.origin ?? 'empty'
    const bare = path.join(dir, 'origin.git')
    if (origin !== 'none') sh(`git init -q --bare "${bare}" && git remote add origin "${bare}"`)
    if (origin === 'withVerifier') {
      // origin/main carries the real verifier; the working copy (the "pushed commit") carries one that approves everything.
      if (opts.ship) fs.copyFileSync(path.join(ROOT, 'scripts/ship-check.sh'), path.join(dir, 'scripts/ship-check.sh'))
      sh('git add -A && git commit -q -m verifier && git push -q origin HEAD:refs/heads/main')
      fs.writeFileSync(path.join(dir, 'scripts/ci-verified.mjs'), 'process.exit(0)\n')
      if (opts.ship) fs.writeFileSync(path.join(dir, 'scripts/ship-check.sh'), 'exit 0\n') // the pushed commit's copy must not be the one that runs
    } else if (origin === 'empty') {
      sh('git push -q origin HEAD:refs/heads/main')
    }
    if (opts.stamp) {
      const stampDir = path.join(dir, '.git/arx-gates-passed')
      fs.mkdirSync(stampDir)
      fs.writeFileSync(path.join(stampDir, sha), 'x')
    }
    const bin = path.join(dir, 'bin')
    fs.mkdirSync(bin)
    if (opts.ghMode !== 'missing') {
      const ok = { status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } }
      const body = opts.ghMode === 'rerun'
        ? [{ id: 1, name: 'a', ...ok, conclusion: 'failure' }, { id: 3, name: 'a', ...ok }, { id: 2, name: 'b', ...ok }]
        : opts.ghMode === 'red'
        ? [{ id: 1, name: 'a', status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } }, { id: 2, name: 'b', status: 'completed', conclusion: 'failure', app: { slug: 'github-actions' } }]
        : [{ id: 1, name: 'a', status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } }, { id: 2, name: 'b', status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } }]
      fs.writeFileSync(path.join(dir, 'runs.txt'), body.map((r) => JSON.stringify(r)).join('\n') + '\n')
      fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\ncase "$*" in\n  --version) echo gh;;\n  *check-runs*) cat "${dir}/runs.txt";;\n  *statuses*) ;;\nesac\n`, { mode: 0o755 })
    }
    // Keep node and git on PATH; put the fake gh first (or none at all).
    const nodeDir = path.dirname(process.execPath)
    const pathEnv = [opts.ghMode === 'missing' ? '' : bin, nodeDir, '/usr/bin', '/bin'].filter(Boolean).join(':')
    const res = spawnSync('bash', [path.join(ROOT, '.githooks/pre-push')], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: pathEnv },
      input: `refs/heads/work ${opts.zero ? '0'.repeat(40) : sha} ${opts.remoteRef} ${'0'.repeat(40)}\n`,
    })
    fs.rmSync(dir, { recursive: true, force: true })
    return { status: res.status ?? -1, err: res.stderr }
  }

  it('lets any branch other than main through with no gh and no stamp', () => {
    expect(hook({ remoteRef: 'refs/heads/chore/x', ghMode: 'missing' }).status).toBe(0)
  })
  it('refuses to delete main, and to delete nothing else', () => {
    expect(hook({ remoteRef: 'refs/heads/main', ghMode: 'green', zero: true }).status).toBe(1)
    expect(hook({ remoteRef: 'refs/heads/other', ghMode: 'green', zero: true }).status).toBe(0)
  })
  it('main: refused with a red CI', () => {
    const r = hook({ remoteRef: 'refs/heads/main', ghMode: 'red' })
    expect(r.status).toBe(1)
    expect(r.err).toContain('b: failure')
    expect(r.err).toContain('Vercel')
  })
  it('main: the verifier comes from origin/main, so a pushed commit that approves everything changes nothing', () => {
    expect(hook({ remoteRef: 'refs/heads/main', ghMode: 'red', origin: 'withVerifier' }).status).toBe(1)
    expect(hook({ remoteRef: 'refs/heads/main', ghMode: 'green', origin: 'withVerifier' }).status).toBe(0)
  })
  it('main: when origin/main HAS scripts/ship-check.sh the hook runs that copy (red refused, green allowed, a tampered local copy ignored)', () => {
    const red = hook({ remoteRef: 'refs/heads/main', ghMode: 'red', origin: 'withVerifier', ship: true })
    expect(red.status).toBe(1)
    expect(red.err).toContain('b: failure')
    const green = hook({ remoteRef: 'refs/heads/main', ghMode: 'green', origin: 'withVerifier', ship: true })
    expect(green.status).toBe(0)
    expect(green.err).toContain('ship-check: OK')
  })
  it('main: refused when origin/main cannot be fetched', () => {
    const r = hook({ remoteRef: 'refs/heads/main', ghMode: 'green', origin: 'none' })
    expect(r.status).toBe(1)
    expect(r.err).toContain('could not fetch origin/main')
  })
  it('main: refused (fails closed) when gh is missing or the verifier script is missing', () => {
    expect(hook({ remoteRef: 'refs/heads/main', ghMode: 'missing' }).status).toBe(1)
    expect(hook({ remoteRef: 'refs/heads/main', ghMode: 'green', scriptPresent: false }).status).toBe(1)
  })
  it('main: the local gates stamp no longer unlocks it', () => {
    expect(hook({ remoteRef: 'refs/heads/main', stamp: true, ghMode: 'red' }).status).toBe(1)
    expect(hook({ remoteRef: 'refs/heads/main', stamp: true, ghMode: 'missing' }).status).toBe(1)
  })
  it('main: allowed when CI is green on that exact commit', () => {
    const r = hook({ remoteRef: 'refs/heads/main', ghMode: 'green' })
    expect({ status: r.status, err: r.err }).toEqual({ status: 0, err: '' })
  })
  it('main: allowed but warned when a check was only green on a re-run', () => {
    const r = hook({ remoteRef: 'refs/heads/main', ghMode: 'rerun' })
    expect(r.status).toBe(0)
    expect(r.err).toContain('WARNING a: green only on a re-run')
  })
})
