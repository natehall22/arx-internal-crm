/** @jest-environment node */
import { spawnSync } from 'child_process'
import { readFileSync } from 'fs'
import { join } from 'path'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

describe('migration 202612040030 (pipeline tickers)', () => {
  const sql = read('supabase/migrations/202612040030_pipeline_tickers.sql')
  it('never calls the per-row lead_in_pipeline rule (it reads the view)', () => {
    expect(sql.replace(/--.*$/gm, '')).not.toMatch(/lead_in_pipeline\s*\(/)
    expect(sql).toMatch(/from public\.pipeline_leads l/)
  })
  it('is SECURITY INVOKER, never dates a deal by its last edit, and keeps no per-row function', () => {
    const code = sql.replace(/--.*$/gm, '')
    expect(code).not.toMatch(/security definer/i)
    expect(code).not.toMatch(/updated_at/)
    expect(code).not.toMatch(/lead_(appt_set|deal)_at/)
  })
  it('is additive and service-role only (no table change; every function revoked from the API roles)', () => {
    expect(sql).not.toMatch(/\b(alter table|drop table|create table|drop column)\b/i)
    const fns = Array.from(new Set(Array.from(sql.matchAll(/create or replace function public\.(\w+)\(/g)).map((m) => m[1])))
    expect(fns.sort()).toEqual(['pipeline_deal_stats', 'pipeline_deal_tile_ids', 'pipeline_deal_tiles', 'pipeline_lead_stats', 'pipeline_lead_tiles', 'pipeline_lead_when_ids', 'pipeline_visible_deals'])
    for (const f of fns) {
      expect(sql).toMatch(new RegExp(`revoke all on function public\\.${f}\\([^;]*from public, anon, authenticated;`))
      expect(sql).toMatch(new RegExp(`grant execute on function public\\.${f}\\([^;]*to service_role;`))
    }
  })
  const run = process.env.ALLOW_SCHEMA_RESET === '1' && process.env.PGHOST ? it : it.skip
  run('scope, stage rule, windows, category limit and tile = list hold against a real Postgres', () => {
    const r = spawnSync('bash', ['supabase/tests/run-pipeline-tickers.sh'], { cwd: process.cwd(), encoding: 'utf8', env: process.env })
    expect(r.stderr.split('\n').filter((l) => !/NOTICE|DETAIL|drop cascades/.test(l)).join('\n').trim()).toBe('')
    expect(r.stdout).toContain('PASS pipeline_tickers')
  })
})
