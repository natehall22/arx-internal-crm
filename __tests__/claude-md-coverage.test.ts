/** @jest-environment node */
import { spawnSync } from 'node:child_process'
import path from 'node:path'

// CLAUDE.md was split into a short core + docs/rules/*.md (2026-12-02). This fails if any sentence of the old file is
// missing from the new set (unless scripts/claude-md-coverage/exceptions.json says why), if CLAUDE.md grows past its cap,
// or if the CLAUDE.md rules index and docs/rules/ disagree. Details: scripts/claude-md-coverage/check.mjs.
test('every old CLAUDE.md rule is still in CLAUDE.md or docs/rules', () => {
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'claude-md-coverage', 'check.mjs')], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`${r.stderr}${r.stdout}`)
}, 60_000)
