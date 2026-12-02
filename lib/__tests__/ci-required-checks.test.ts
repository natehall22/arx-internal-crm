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

describe('required list vs .github/workflows/ci.yml', () => {
  const ci = read('.github/workflows/ci.yml')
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
    const gates = [...ci.matchAll(/^\s+- gate: (.+)$/gm)].map((m) => m[1].trim())
    for (const g of gates) expect(required).toContain(g)
    const jobNames = [...ci.matchAll(/^    name: ([^$\n]+)$/gm)].map((m) => m[1].trim())
    for (const j of jobNames) expect(required).toContain(j)
    expect(required).toEqual(expect.arrayContaining(['phone suite 1/4', 'phone suite 2/4', 'phone suite 3/4', 'phone suite 4/4', 'phone build']))
  })
  it('every gate in scripts/gates.sh that CI can run has a CI job', () => {
    const sh = read('scripts/gates.sh')
    for (const name of ['hardcode ratchet', 'roofing words', 'org scope', 'jest', 'typescript', 'lint', 'build']) {
      expect(sh).toContain(`"${name}"`)
      expect(required).toContain(name)
    }
  })
  it('CI runs on every branch push, not on pull_request (a PR run tests a merge commit, not the commit that reaches main)', () => {
    expect(ci).toMatch(/^on:\n {2}push:\n {4}branches: \['\*\*'\]/m)
    expect(ci).not.toMatch(/^ {2}pull_request:/m)
  })
  it('the phone suite runs against a production build with the harness flag only on those jobs', () => {
    expect(ci).toContain('PHONE_SERVER: start')
    expect(ci).toContain('NEXT_PUBLIC_SUPABASE_URL: http://127.0.0.1:9')
    expect(ci.split('\n').filter((l) => !l.trim().startsWith('#') && l.includes('ENABLE_DEV_HARNESS'))).toEqual([]) // set by playwright.config.ts for `next start`, never in a workflow env a deploy could copy
    expect(read('playwright.config.ts')).toContain('ENABLE_DEV_HARNESS=1')
  })
})

describe('.githooks/pre-push', () => {
  // A throwaway repo with a fake `gh` that answers from a file, so the hook runs for real.
  function hook(opts: { remoteRef: string; stamp?: boolean; ghMode?: 'green' | 'red' | 'missing'; scriptPresent?: boolean }): { status: number; err: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prepush-'))
    const sh = (cmd: string, env: NodeJS.ProcessEnv = {}) => execFileSync('bash', ['-c', cmd], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } })
    sh('git init -q && git config user.email a@b.c && git config user.name t && git commit -q --allow-empty -m x')
    const sha = sh('git rev-parse HEAD').trim()
    fs.mkdirSync(path.join(dir, 'scripts'))
    if (opts.scriptPresent !== false) {
      fs.copyFileSync(SCRIPT, path.join(dir, 'scripts/ci-verified.mjs'))
      fs.writeFileSync(path.join(dir, 'scripts/ci-required-checks.txt'), 'a\nb\n')
    }
    if (opts.stamp) {
      const stampDir = path.join(dir, '.git/arx-gates-passed')
      fs.mkdirSync(stampDir)
      fs.writeFileSync(path.join(stampDir, sha), 'x')
    }
    const bin = path.join(dir, 'bin')
    fs.mkdirSync(bin)
    if (opts.ghMode !== 'missing') {
      const body = opts.ghMode === 'red'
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
      input: `refs/heads/work ${sha} ${opts.remoteRef} ${'0'.repeat(40)}\n`,
    })
    fs.rmSync(dir, { recursive: true, force: true })
    return { status: res.status ?? -1, err: res.stderr }
  }

  it('lets any branch other than main through with no stamp and no gh', () => {
    expect(hook({ remoteRef: 'refs/heads/chore/x', ghMode: 'missing' }).status).toBe(0)
  })
  it('main: refused with no stamp and no green CI', () => {
    expect(hook({ remoteRef: 'refs/heads/main', ghMode: 'red' }).status).toBe(1)
  })
  it('main: refused (fails closed) when gh is missing', () => {
    expect(hook({ remoteRef: 'refs/heads/main', ghMode: 'missing' }).status).toBe(1)
  })
  it('main: refused when the verifier script is missing', () => {
    expect(hook({ remoteRef: 'refs/heads/main', ghMode: 'green', scriptPresent: false }).status).toBe(1)
  })
  it('main: allowed with the local stamp, even without gh', () => {
    expect(hook({ remoteRef: 'refs/heads/main', stamp: true, ghMode: 'missing' }).status).toBe(0)
  })
  it('main: allowed when CI is green on that exact commit', () => {
    const r = hook({ remoteRef: 'refs/heads/main', ghMode: 'green' })
    expect({ status: r.status, err: r.err }).toEqual({ status: 0, err: '' })
  })
})
