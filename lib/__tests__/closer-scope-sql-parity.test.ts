/** @jest-environment node */
/**
 * Closers see only their own customers and deals (lib/closer-scope.ts). Migration 202612220237 puts the same rule in the database
 * (restrictive closer_own_records on customers and opportunities) through arx_private.deal_mine / customer_mine, on top of
 * arx_private.opp_mine / job_mine (202610290080). The SQL copy is the TS rule PLUS what the older closer_own_deals policies already
 * show a closer (the proposal creator on a deal; a job by job_mine: creator, project owner, proposal), so a job or proposal page they
 * can open never shows a blank customer. This fails when the two sides name different people, or a different closer role list.
 */
import fs from 'fs'
import path from 'path'

import { isCloserScoped } from '@/lib/deal-scope'
import { ownsJob } from '@/lib/closer-scope'
import { ownsDeal } from '@/lib/threads/visibility'

const root = path.resolve(__dirname, '../..')
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')
const code = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
const fnBody = (sql: string, name: string) => {
  const s = code(sql)
  const at = s.indexOf(`create or replace function ${name}(`)
  expect(at).toBeGreaterThanOrEqual(0)
  return s.slice(at, s.indexOf('$$;', s.indexOf('$$', at) + 2))
}

const S3 = read('supabase/migrations/202612220237_s3_rls_credit_money_writes.sql')
const BASE = read('supabase/migrations/202610290080_closer_deal_scope_and_pricebook_costs.sql')

describe('closer own-records: SQL copy matches lib/closer-scope.ts', () => {
  test('a deal is theirs: opp_mine people + appointment canvasser = dealRefsFor + ownsDeal', () => {
    const oppMine = fnBody(BASE, 'arx_private.opp_mine')
    for (const col of ['o.owner_user_id = p_user', 'o.setter_user_id = p_user', 'o.assigned_user_id = p_user', 'l.closer_user_id = p_user', 'a.closer_user_id = p_user']) {
      expect(oppMine).toContain(col)
    }
    const dealMine = fnBody(S3, 'arx_private.deal_mine')
    expect(dealMine).toContain('arx_private.opp_mine(p_user, p_opp)')
    expect(dealMine).toContain('a.canvasser_user_id = p_user')
    // closer_own_deals parity: a deal they wrote a proposal on
    expect(dealMine).toContain('p.opportunity_id = p_opp and p.created_by = p_user')

    // The TS side: dealRefsFor reads exactly these columns, and ownsDeal accepts each of them.
    const refs = read('lib/threads/get-thread.ts')
    const fn = refs.slice(refs.indexOf('export async function dealRefsFor'), refs.indexOf('export async function loadDeal'))
    for (const col of ['owner_user_id', 'setter_user_id', 'assigned_user_id', 'lead_id', 'closer_user_id', 'canvasser_user_id']) expect(fn).toContain(col)
    const me = { userId: 'u1' }
    expect(ownsDeal(me, { owner_user_id: 'u1', setter_user_id: null })).toBe(true)
    expect(ownsDeal(me, { owner_user_id: null, setter_user_id: 'u1' })).toBe(true)
    expect(ownsDeal(me, { owner_user_id: null, setter_user_id: null, closer_user_ids: ['u1'] })).toBe(true)
    expect(ownsDeal(me, { owner_user_id: null, setter_user_id: null, extra_user_ids: ['u1'] })).toBe(true)
    expect(ownsDeal(me, { owner_user_id: 'u2', setter_user_id: 'u3', closer_user_ids: ['u4'], extra_user_ids: ['u5'] })).toBe(false)
  })

  test('a customer is theirs: one of its deals, or a job they sold / whose project they own / whose deal is theirs', () => {
    const body = fnBody(S3, 'arx_private.customer_mine')
    expect(body).toContain('o.customer_id = p_customer and arx_private.deal_mine(p_user, o.id)')
    expect(body).toContain('j.customer_id = p_customer')
    expect(body).toContain('j.salesperson_id = p_user')
    expect(body).toContain('arx_private.job_mine(p_user, j.id)')
    expect(body).toContain('arx_private.deal_mine(p_user, pr.opportunity_id)')
    // job_mine (the closer_own_deals job rule) covers the project owner (ownsJob) and adds the creator and the proposal people
    const jobMine = fnBody(BASE, 'arx_private.job_mine')
    for (const part of ['j.created_by = p_user', 'arx_private.project_mine(p_user, j.project_id)', 'arx_private.proposal_mine(p_user, j.accepted_proposal_id)', 'arx_private.proposal_mine(p_user, j.linked_proposal_id)']) {
      expect(jobMine).toContain(part)
    }
    expect(fnBody(BASE, 'arx_private.project_mine')).toContain('pr.owner_user_id = p_user')
    const none = { owner_user_id: null, setter_user_id: null }
    expect(ownsJob('u1', { salesperson_id: 'u1', project_owner_user_id: null, deal: null })).toBe(true)
    expect(ownsJob('u1', { salesperson_id: null, project_owner_user_id: 'u1', deal: null })).toBe(true)
    expect(ownsJob('u1', { salesperson_id: null, project_owner_user_id: null, deal: { ...none, closer_user_ids: ['u1'] } })).toBe(true)
    expect(ownsJob('u1', { salesperson_id: 'u2', project_owner_user_id: 'u3', deal: none })).toBe(false)
  })

  test('who is a closer: is_closer_self role list = isCloserScoped, never a super admin', () => {
    const body = fnBody(BASE, 'public.is_closer_self')
    const roles = ((body.match(/in \(([^)]*)\)/) || [])[1] || '').split(',').map((x) => x.trim().replace(/'/g, '')).filter(Boolean)
    expect(roles.sort()).toEqual(['closer', 'rep', 'sales_rep'])
    expect(body).toContain('not coalesce(u.is_super_admin, false)')
    for (const r of roles) {
      expect(isCloserScoped({ role: r })).toBe(true)
      expect(isCloserScoped({ role: r, is_super_admin: true })).toBe(false)
    }
    for (const r of ['admin', 'owner', 'operations', 'sales_manager', 'regional_manager', 'setter']) expect(isCloserScoped({ role: r })).toBe(false)
  })

  test('the policies: restrictive, SELECT only, closers only', () => {
    const s = code(S3)
    expect(s).toContain('create policy closer_own_records on public.customers as restrictive for select to authenticated\n  using ((not (select public.is_closer_self())) or public.customer_is_mine_self(id));')
    expect(s).toContain('create policy closer_own_records on public.opportunities as restrictive for select to authenticated\n  using ((not (select public.is_closer_self())) or public.deal_is_mine_self(id));')
  })
})
