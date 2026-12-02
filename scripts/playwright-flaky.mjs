#!/usr/bin/env node
// Turns a Playwright JSON report into GitHub warning annotations + job-summary lines for every FLAKY test (failed, then passed on retry).
// node scripts/playwright-flaky.mjs test-results/report.json   - exit 0 always (flaky is a warning; the shard's own result decides pass/fail).
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** Pure: [{ title, file, project, retries }] for every spec whose result is flaky. */
export function flakyTests(report) {
  const out = []
  const walk = (suite, file) => {
    const f = suite.file || file
    for (const spec of suite.specs || []) {
      for (const t of spec.tests || []) {
        if (t.status === 'flaky') out.push({ title: spec.title, file: spec.file || f, project: t.projectName, retries: (t.results || []).length - 1 })
      }
    }
    for (const child of suite.suites || []) walk(child, f)
  }
  for (const s of report.suites || []) walk(s, s.file)
  return out
}

function main() {
  const file = process.argv[2]
  if (!file || !existsSync(file)) { console.log(`playwright-flaky: no report at ${file} (the suite did not get as far as writing one)`); return 0 }
  const list = flakyTests(JSON.parse(readFileSync(file, 'utf8')))
  for (const t of list) console.log(`::warning file=${t.file},title=Flaky test::[${t.project}] ${t.title} failed and passed on retry`)
  const summary = process.env.GITHUB_STEP_SUMMARY
  if (summary && list.length) appendFileSync(summary, `### Flaky tests (passed only on retry): ${list.length}\n${list.map((t) => `- [${t.project}] ${t.title}`).join('\n')}\n`)
  console.log(list.length ? `playwright-flaky: ${list.length} flaky test(s)` : 'playwright-flaky: none')
  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main())
