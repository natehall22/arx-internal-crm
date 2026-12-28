import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { ALWAYS_LISTED_SOURCES, __resetPipelineLeadsProbe, pipelineLeadsViewReady, selectPipelineLeads } from '@/lib/pipeline-leads'

const MIGRATIONS = join(process.cwd(), 'supabase/migrations')

/** The newest numbered migration whose SQL (before its ROLLBACK note) matches `re`. */
function newestDefining(re: RegExp): { file: string; sql: string } {
  const files = readdirSync(MIGRATIONS).filter((f) => /^\d+_.*\.sql$/.test(f)).sort()
  for (let i = files.length - 1; i >= 0; i -= 1) {
    const sql = readFileSync(join(MIGRATIONS, files[i]), 'utf8').split('-- ROLLBACK')[0]
    if (re.test(sql)) return { file: files[i], sql }
  }
  throw new Error(`no migration matches ${re}`)
}

/** The rule itself: the `coalesce( … , false)` expression, whitespace-normalized. */
function rule(sql: string, after: RegExp): string {
  const start = sql.search(after)
  expect(start).toBeGreaterThanOrEqual(0)
  const body = sql.slice(start)
  const open = body.indexOf('coalesce(')
  const close = body.indexOf('false)', open)
  expect(open).toBeGreaterThanOrEqual(0)
  expect(close).toBeGreaterThan(open)
  return body.slice(open, close + 'false)'.length).replace(/\s+/g, ' ').trim()
}

// ONE pipeline rule, two spellings (the computed column for row-security callers, the inline view for fast server lists).
describe('pipeline_leads view = lead_in_pipeline', () => {
  it('the newest view and the newest function say the same thing', () => {
    const fn = newestDefining(/create or replace function public\.lead_in_pipeline\(/)
    const view = newestDefining(/create or replace view public\.pipeline_leads/)
    expect(rule(view.sql, /create or replace view public\.pipeline_leads/)).toBe(rule(fn.sql, /create or replace function public\.lead_in_pipeline\(/))
  })

  it('the New Lead form’s always-listed sources are the view’s own', () => {
    const view = newestDefining(/create or replace view public\.pipeline_leads/).sql
    const list = view.match(/lower\(coalesce\(l\.source, ''\)\) in \(([^)]*)\)/)![1]
    expect(list.split(',').map((s) => s.trim().replace(/'/g, ''))).toEqual(ALWAYS_LISTED_SOURCES)
    expect(view).toContain("like 'website%'")
  })

  it('the view is server only', () => {
    const view = newestDefining(/create or replace view public\.pipeline_leads/).sql
    expect(view).toMatch(/revoke all on public\.pipeline_leads from public, anon, authenticated/)
    expect(view).toMatch(/grant select on public\.pipeline_leads to service_role/)
  })
})

type Call = { table: string; ops: Array<[string, unknown[]]> }
function fakeClient(probeError: { code?: string; message?: string } | null) {
  const calls: Call[] = []
  const client = {
    from(table: string) {
      const call: Call = { table, ops: [] }
      calls.push(call)
      const q: any = new Proxy(
        {},
        {
          get(_t, prop: string) {
            if (prop === 'then') return (res: (v: unknown) => void) => res({ data: [], error: table === 'pipeline_leads' ? probeError : null })
            return (...args: unknown[]) => {
              call.ops.push([prop, args])
              return q
            }
          },
        }
      )
      return q
    },
  }
  return { client: client as never, calls }
}

describe('lib/pipeline-leads', () => {
  beforeEach(() => __resetPipelineLeadsProbe())

  it('reads the view, company-scoped, once it exists', async () => {
    const { client, calls } = fakeClient(null)
    expect(await pipelineLeadsViewReady(client, 'org-a')).toBe(true)
    expect(calls[0].ops).toContainEqual(['eq', ['org_id', 'org-a']])
    await selectPipelineLeads(client, true, 'org-a', 'id').order('id')
    const last = calls[calls.length - 1]
    expect(last.table).toBe('pipeline_leads')
    expect(last.ops).toContainEqual(['eq', ['org_id', 'org-a']])
    expect(last.ops.some(([op, a]) => op === 'eq' && (a as unknown[])[0] === 'lead_in_pipeline')).toBe(false)
    expect(last.ops).toContainEqual(['order', ['id']])
  })

  it('a view dropped after the probe saw it: the same query re-runs on the old path, and the cache is cleared', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const ok = fakeClient(null)
    expect(await pipelineLeadsViewReady(ok.client, 'org-a')).toBe(true)
    const gone = fakeClient({ code: '42P01', message: 'relation "public.pipeline_leads" does not exist' })
    const res = await selectPipelineLeads(gone.client, true, 'org-a', 'id').eq('status', 'new').range(0, 9)
    expect(res.error).toBeNull()
    expect(gone.calls.map((c) => c.table)).toEqual(['pipeline_leads', 'leads'])
    const retry = gone.calls[1]
    expect(retry.ops).toContainEqual(['eq', ['lead_in_pipeline', true]])
    expect(retry.ops).toContainEqual(['eq', ['status', 'new']])
    expect(retry.ops).toContainEqual(['range', [0, 9]])
    // The next request does not trust the view any more.
    expect(await pipelineLeadsViewReady(gone.client, 'org-a')).toBe(false)
    warn.mockRestore()
  })

  it('before the migration: leads + lead_in_pipeline (the old path), company-scoped', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const { client, calls } = fakeClient({ code: 'PGRST205', message: "Could not find the table 'public.pipeline_leads' in the schema cache" })
    expect(await pipelineLeadsViewReady(client, 'org-a')).toBe(false)
    await selectPipelineLeads(client, false, 'org-a', 'id', { count: 'exact', head: true })
    const last = calls[calls.length - 1]
    expect(last.table).toBe('leads')
    expect(last.ops).toContainEqual(['eq', ['org_id', 'org-a']])
    expect(last.ops).toContainEqual(['eq', ['lead_in_pipeline', true]])
    warn.mockRestore()
  })

  it('any other probe error also uses the old path and is not remembered', async () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => {})
    const bad = fakeClient({ code: '57014', message: 'canceling statement due to statement timeout' })
    expect(await pipelineLeadsViewReady(bad.client, 'org-a')).toBe(false)
    const good = fakeClient(null)
    expect(await pipelineLeadsViewReady(good.client, 'org-a')).toBe(true)
    err.mockRestore()
  })
})
