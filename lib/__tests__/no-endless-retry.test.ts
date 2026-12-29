/** A database function never raises 40001: PostgREST repeats that code by itself, without end (docs/rules/infra-and-tech-debt.md). */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { isChangedMeanwhile } from '@/lib/supabase/errors'

const DIR = join(process.cwd(), 'supabase/migrations')

it('the latest definition of every function', () => {
  const latest = new Map<string, string>()
  for (const f of readdirSync(DIR).filter((x) => /^\d.*\.sql$/.test(x)).sort()) {
    const text = readFileSync(join(DIR, f), 'utf8')
    for (const m of Array.from(text.matchAll(/create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?"?([\w.]+)"?\s*\([\s\S]*?\bas\s+(\$\w*\$)[\s\S]*?\2/gi))) latest.set(m[1].toLowerCase(), m[0])
  }
  expect(latest.size).toBeGreaterThan(100)
  for (const known of ['service_plan_save', 'payroll_add_recurring_commission', 'payroll_add_commission_changes']) expect(latest.has(known)).toBe(true)
  const raising = Array.from(latest).filter(([, body]) => /errcode\s*=\s*('40001'|'?serialization_failure)|raise\s+(exception\s+)?serialization_failure/i.test(body)).map(([name]) => name)
  // payroll_add_commission_changes: replaced by migration 202612290510 (its own branch). Delete this line once that is on main.
  expect(raising.filter((n) => n !== 'payroll_add_commission_changes')).toEqual([])
})

it('the app takes the old and the new code alike', () => {
  expect([{ code: 'PT409' }, { code: '40001' }, { code: '55006' }, {}, null].map(isChangedMeanwhile)).toEqual([true, true, false, false, false])
})
