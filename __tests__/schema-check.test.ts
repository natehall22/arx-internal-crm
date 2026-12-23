/**
 * @jest-environment node
 */
// The gate: no query names a column or embed production does not have (scripts/schema-check.mjs).
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const script = path.join(process.cwd(), 'scripts/schema-check.mjs')
const run = (...files: string[]) => spawnSync('node', [script, ...files], { encoding: 'utf8' })

function problemsIn(code: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'schema-check-'))
  try {
    const file = path.join(dir, 'q.ts')
    writeFileSync(file, code)
    return run(file).stderr
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

it('the whole app asks only for names the database has', () => {
  const r = run()
  expect(r.stderr).toBe('')
  expect(r.status).toBe(0)
  // A resolver that silently stops reading lists would pass everything.
  expect(Number(/(\d+) column lists ok/.exec(r.stdout)?.[1])).toBeGreaterThan(3500)
}, 60_000)

// Each line is a bug that shipped and emptied a screen.
it.each([
  [`db.from('users').select('org_id, google_refresh_token')`, 'users.google_refresh_token does not exist'],
  [`db.from('sub_contractors').select('id, name')`, 'sub_contractors.name does not exist'],
  [`db.from('production_jobs').select('id, pm:users!production_jobs_assigned_pm_fkey(full_name)')`, 'no relationship for embed'],
  [`db.from('work_orders').select('job_id, due_date')`, 'work_orders.due_date does not exist'],
  [`db.from('roof_measurements').select('*, opportunities(id, status)')`, 'no relationship for embed "opportunities"'],
  [`db.from('inspection_status_updates').select('outcome').order('completed_at')`, 'inspection_status_updates.completed_at does not exist'],
  [`db.from('opportunities').select('id, name')`, 'opportunities.name does not exist'],
  [`db.from('production_jobs').select('assigned_pm_id, created_by')`, 'production_jobs.assigned_pm_id does not exist'],
  [`db.from('user_comp_plans').select('comp_plans(plan_type, flat_rate)')`, 'comp_plans.flat_rate does not exist'],
  [`db.from('commissions').select('*, commissionable_amount')`, 'commissions.commissionable_amount does not exist'],
  [`db.from('job_invoices').select('id, production_jobs!inner(org_id)')`, 'is ambiguous'],
  [`const COLS = 'id, nope'; db.from('users').update({}).eq('id', 1).select(COLS)`, 'users.nope does not exist'],
  [`db.from('not_a_table').select('*')`, 'table "not_a_table" does not exist'],
])('refuses %s', (code, message) => {
  expect(problemsIn(code)).toContain(message)
})

it('accepts aliases, casts, json paths, named keys, counts and a key column used as the embed name', () => {
  expect(
    problemsIn(`db.from('job_invoices').select('n:invoice_number, id::text, production_jobs!job_invoices_job_id_fkey!inner(org_id, job_checklist->0)')
      db.from('users').select('*, user_permissions!user_permissions_user_id_fkey(permission_id, permissions(*))').eq('org_id', 1)
      db.from('production_jobs').select('id, job_invoices!job_invoices_job_id_fkey(count), customer:customer_id(name)')`)
  ).toBe('')
})
