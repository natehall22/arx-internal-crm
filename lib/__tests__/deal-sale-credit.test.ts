import { checkSaleCreditChange, diffSaleCredit, isSelfGenSetterClearOnly, loadDealSaleCredit } from '@/lib/deal-sale-credit'

const current = { closerUserId: 'closer', setterUserId: 'setter', isSelfGenerated: false }
const owner = { id: 'o', is_super_admin: true }
const rep = { id: 'r', is_super_admin: false }

describe('diffSaleCredit', () => {
  it('reports only real changes', () => {
    expect(diffSaleCredit(current, { closerUserId: 'closer', setterUserId: 'setter' })).toEqual({})
    expect(diffSaleCredit(current, { setterUserId: null })).toEqual({ setterUserId: null })
    expect(diffSaleCredit(current, {})).toEqual({})
  })
  it('confirming an unconfirmed self-gen flag is a change', () => {
    expect(diffSaleCredit({ ...current, isSelfGenerated: null }, { isSelfGenerated: false })).toEqual({ isSelfGenerated: false })
  })
})

describe('checkSaleCreditChange', () => {
  const merged = { ...current, setterUserId: 'other' }
  const changed = { setterUserId: 'other' }

  it('anyone allowed to sign can confirm credit before signing', () => {
    expect(checkSaleCreditChange({ locked: false, actor: rep, merged, changed, reason: null })).toBeNull()
  })
  it('after signing only a super admin may change it', () => {
    expect(checkSaleCreditChange({ locked: true, actor: rep, merged, changed, reason: 'x' })?.status).toBe(403)
  })
  it('after signing a reason is required', () => {
    expect(checkSaleCreditChange({ locked: true, actor: owner, merged, changed, reason: '  ' })?.status).toBe(400)
    expect(checkSaleCreditChange({ locked: true, actor: owner, merged, changed, reason: 'wrong setter' })).toBeNull()
  })
  it('no change is always fine, even locked', () => {
    expect(checkSaleCreditChange({ locked: true, actor: rep, merged: current, changed: {}, reason: null })).toBeNull()
  })
  it('self-generated with a separate setter is rejected', () => {
    const m = { closerUserId: 'c', setterUserId: 's', isSelfGenerated: true }
    expect(checkSaleCreditChange({ locked: false, actor: rep, merged: m, changed: { isSelfGenerated: true }, reason: null })?.status).toBe(400)
  })
})

import { saleCreditLockBlock, SALE_CREDIT_LOCKED_MESSAGE } from '@/lib/deal-sale-credit'

function fakeLockAdmin(signedOppIds: string[], leadOpps: string[] = []) {
  return {
    from: (table: string) => {
      const q: any = {}
      let eqs: Record<string, string> = {}
      q.select = () => q
      q.eq = (k: string, v: string) => { eqs[k] = v; return q }
      q.in = () => q
      q.limit = () => q
      q.then = (resolve: (v: unknown) => unknown) =>
        resolve(
          table === 'opportunities'
            ? { data: leadOpps.map((id) => ({ id })), error: null }
            : { data: signedOppIds.includes(eqs.opportunity_id) ? [{ id: 'c' }] : [], error: null }
        )
      return q
    },
  } as any
}

describe('saleCreditLockBlock', () => {
  it('blocks a non-super-admin on a signed deal', async () => {
    const msg = await saleCreditLockBlock(fakeLockAdmin(['o1']), { orgId: 'org', opportunityId: 'o1', actor: { is_super_admin: false } })
    expect(msg).toBe(SALE_CREDIT_LOCKED_MESSAGE)
  })
  it('blocks via the lead\'s opportunities', async () => {
    const msg = await saleCreditLockBlock(fakeLockAdmin(['o2'], ['o2']), { orgId: 'org', leadId: 'l1', actor: {} })
    expect(msg).toBe(SALE_CREDIT_LOCKED_MESSAGE)
  })
  it('lets a super admin through and ignores unsigned deals', async () => {
    expect(await saleCreditLockBlock(fakeLockAdmin(['o1']), { orgId: 'org', opportunityId: 'o1', actor: { is_super_admin: true } })).toBeNull()
    expect(await saleCreditLockBlock(fakeLockAdmin([]), { orgId: 'org', opportunityId: 'o1', actor: {} })).toBeNull()
  })
})

describe('self-generated deals have no setter to confirm', () => {
  const selfGen = { closerUserId: 'closer', setterUserId: 'pin', isSelfGenerated: true }
  it('clearing the setter on a self-generated deal is not a credit change that needs an owner', () => {
    expect(isSelfGenSetterClearOnly(selfGen, diffSaleCredit(selfGen, { setterUserId: null }))).toBe(true)
  })
  it('anything else still is: ticking self-generated, changing the closer, or setting a different setter', () => {
    expect(isSelfGenSetterClearOnly({ ...selfGen, isSelfGenerated: false }, { setterUserId: null })).toBe(false)
    expect(isSelfGenSetterClearOnly(selfGen, { setterUserId: null, closerUserId: 'x' })).toBe(false)
    expect(isSelfGenSetterClearOnly(selfGen, { setterUserId: 'someone' })).toBe(false)
    expect(isSelfGenSetterClearOnly({ ...selfGen, isSelfGenerated: null }, { setterUserId: null })).toBe(false)
  })
  it('after signing the lock is unchanged: a non-owner still gets 403 for clearing it', () => {
    const merged = { ...selfGen, setterUserId: null }
    expect(checkSaleCreditChange({ locked: true, actor: rep, merged, changed: { setterUserId: null }, reason: 'x' })?.status).toBe(403)
  })
})

describe('loadDealSaleCredit pin-owner fallback', () => {
  const adminFor = (opp: Record<string, unknown>) =>
    ({
      from: (table: string) => {
        const q: any = {}
        q.select = () => q
        q.eq = () => q
        q.in = () => q
        q.limit = () => q
        q.maybeSingle = async () => ({ data: table === 'opportunities' ? opp : { owner_user_id: 'pin-owner' }, error: null })
        q.then = (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null })
        return q
      },
    }) as any
  const base = { id: 'o1', owner_user_id: 'closer', setter_user_id: null, self_generated_source: null, lead_id: 'l1' }
  it('fills the canvass pin owner in as setter on an ordinary deal', async () => {
    const r = await loadDealSaleCredit(adminFor({ ...base, is_self_generated: false }), 'org', 'o1')
    expect(r?.credit.setterUserId).toBe('pin-owner')
  })
  it('does not on a self-generated deal', async () => {
    const r = await loadDealSaleCredit(adminFor({ ...base, is_self_generated: true }), 'org', 'o1')
    expect(r?.credit.setterUserId).toBeNull()
  })
})

import { saveDealSaleCredit } from '@/lib/deal-sale-credit'

/** A tiny stateful fake of the tables saveDealSaleCredit touches (updates honour .eq/.is guards, like the database). */
function fakeWriterAdmin(opp: Record<string, unknown>, opts: { signed: boolean; auditFails: boolean }) {
  const row: Record<string, unknown> = { ...opp }
  const calls = { rpc: 0, audit: 0 }
  const activities: Array<Record<string, unknown>> = []
  const hooks: { afterRpc?: () => void } = {}
  const q = (table: string) => {
    const state: { op: string; patch?: Record<string, unknown>; guards: Array<[string, unknown]> } = { op: 'select', guards: [] }
    const chain: any = {
      select: () => chain,
      eq: (c: string, v: unknown) => { state.guards.push([c, v]); return chain },
      is: (c: string, v: unknown) => { state.guards.push([c, v]); return chain },
      in: () => chain,
      limit: () => chain,
      update: (patch: Record<string, unknown>) => { state.op = 'update'; state.patch = patch; return chain },
      insert: async (v: any) => {
        if (table === 'payroll_override_audit') { calls.audit++; return { error: opts.auditFails ? { message: 'boom' } : null } }
        if (table === 'activities') activities.push(v)
        return { error: null }
      },
      maybeSingle: async () => ({ data: table === 'opportunities' ? { ...row } : null, error: null }),
      then: (resolve: (v: unknown) => unknown) => {
        if (state.op === 'update' && table === 'opportunities') {
          const ok = state.guards.every(([c, v]) => c === 'id' || c === 'org_id' || row[c] === v)
          if (ok) Object.assign(row, state.patch)
          return resolve({ data: ok ? [{ id: 'o1' }] : [], error: null })
        }
        if (table === 'order_form_contracts') return resolve({ data: opts.signed ? [{ id: 'c1' }] : [], error: null })
        if (table === 'users') return resolve({ data: [{ id: 'u-new', full_name: 'New' }], error: null })
        return resolve({ data: [], error: null })
      },
    }
    return chain
  }
  return {
    row,
    calls,
    activities,
    hooks,
    admin: {
      from: (t: string) => q(t),
      // The real RPC stamps the flag, marks it manual and logs "confirmed" on the deal.
      rpc: async (_fn: string, a: { p_is_self_generated: boolean }) => {
        calls.rpc++
        Object.assign(row, { is_self_generated: a.p_is_self_generated, self_generated_source: 'manual' })
        activities.push({ type: 'status_change', body: 'Payroll attribution confirmed' })
        hooks.afterRpc?.()
        return { error: null }
      },
    } as any,
  }
}
describe('saveDealSaleCredit: a failed audit row reverts the RAW stored columns', () => {
  const superAdmin = { id: 'sa', is_super_admin: true, full_name: 'Owner' }
  const base = { id: 'o1', owner_user_id: 'c', setter_user_id: null, lead_id: null }

  it('unconfirmed flag -> ticked after signing -> audit insert fails -> both raw columns are back', async () => {
    const f = fakeWriterAdmin({ ...base, is_self_generated: null, self_generated_source: null }, { signed: true, auditFails: true })
    const r = await saveDealSaleCredit(f.admin, { orgId: 'org', opportunityId: 'o1', actor: superAdmin, next: { isSelfGenerated: true }, reason: 'found it myself' })
    expect(r).toMatchObject({ ok: false, status: 500 })
    expect(f.calls.rpc).toBe(1) // it was written…
    expect(f.row.is_self_generated).toBeNull() // …and is back to the raw stored value, not left manual/true
    expect(f.row.self_generated_source).toBeNull()
  })

  it('a guessed flag (inferred) is restored as the guess, not as "confirmed"', async () => {
    const f = fakeWriterAdmin({ ...base, is_self_generated: true, self_generated_source: 'inferred_setter_equals_owner' }, { signed: true, auditFails: true })
    await saveDealSaleCredit(f.admin, { orgId: 'org', opportunityId: 'o1', actor: superAdmin, next: { isSelfGenerated: false }, reason: 'no' })
    expect(f.row.is_self_generated).toBe(true)
    expect(f.row.self_generated_source).toBe('inferred_setter_equals_owner')
  })

  it('setter, closer and flag change together and are all restored together', async () => {
    const f = fakeWriterAdmin({ ...base, setter_user_id: 's', is_self_generated: true, self_generated_source: 'manual' }, { signed: true, auditFails: true })
    await saveDealSaleCredit(f.admin, { orgId: 'org', opportunityId: 'o1', actor: superAdmin, next: { isSelfGenerated: false, setterUserId: null, closerUserId: 'u-new' }, reason: 'x' })
    expect(f.row).toMatchObject({ owner_user_id: 'c', setter_user_id: 's', is_self_generated: true, self_generated_source: 'manual' })
  })

  it('with the audit written the change stands', async () => {
    const f = fakeWriterAdmin({ ...base, is_self_generated: null, self_generated_source: null }, { signed: true, auditFails: false })
    const r = await saveDealSaleCredit(f.admin, { orgId: 'org', opportunityId: 'o1', actor: superAdmin, next: { isSelfGenerated: true }, reason: 'found it myself' })
    expect(r.ok).toBe(true)
    expect(f.row).toMatchObject({ is_self_generated: true, self_generated_source: 'manual' })
  })

  it('untick self-generated AND keep the separate setter is one valid save (checked on the combined result)', async () => {
    const f = fakeWriterAdmin({ ...base, setter_user_id: 's', is_self_generated: true, self_generated_source: 'manual' }, { signed: false, auditFails: false })
    const r = await saveDealSaleCredit(f.admin, { orgId: 'org', opportunityId: 'o1', actor: superAdmin, next: { isSelfGenerated: false, setterUserId: 's' } })
    expect(r.ok).toBe(true)
  })
})

describe('saveDealSaleCredit: the revert is narrow', () => {
  const superAdmin = { id: 'sa', is_super_admin: true, full_name: 'Owner' }
  const base = { id: 'o1', owner_user_id: 'c', setter_user_id: 's', lead_id: null }

  it('only the columns this save changed are touched (a flag-only save leaves the setter alone)', async () => {
    const f = fakeWriterAdmin({ ...base, is_self_generated: null, self_generated_source: null }, { signed: true, auditFails: true })
    f.hooks.afterRpc = () => { f.row.setter_user_id = 'newer-setter' } // someone edits the setter after our write
    await saveDealSaleCredit(f.admin, { orgId: 'org', opportunityId: 'o1', actor: superAdmin, next: { isSelfGenerated: false }, reason: 'x' })
    expect(f.row.setter_user_id).toBe('newer-setter')
    expect(f.row.is_self_generated).toBeNull()
  })

  it('a concurrent newer edit of a changed column is left alone', async () => {
    const f = fakeWriterAdmin({ ...base, is_self_generated: true, self_generated_source: 'manual' }, { signed: true, auditFails: true })
    f.hooks.afterRpc = () => { f.row.is_self_generated = true; f.row.self_generated_source = 'manual' } // another save re-set it after ours
    const r = await saveDealSaleCredit(f.admin, { orgId: 'org', opportunityId: 'o1', actor: superAdmin, next: { isSelfGenerated: false, setterUserId: null }, reason: 'x' })
    expect(r).toMatchObject({ ok: false })
    // our write made the flag false/manual; the other save then made it true/manual -> the guard (value we wrote) no longer matches
    expect(f.row.is_self_generated).toBe(true)
    expect(f.activities.some((a) => String(a.body).includes('reversed'))).toBe(false) // nothing was reverted, so no correcting line
  })

  it('the confirmation the RPC logged gets a correcting history line when it is reverted (history is not deleted)', async () => {
    const f = fakeWriterAdmin({ ...base, setter_user_id: null, is_self_generated: null, self_generated_source: null }, { signed: true, auditFails: true })
    await saveDealSaleCredit(f.admin, { orgId: 'org', opportunityId: 'o1', actor: superAdmin, next: { isSelfGenerated: true }, reason: 'x' })
    expect(f.activities.map((a) => a.body)).toEqual([
      'Payroll attribution confirmed',
      'Payroll attribution confirmation reversed: the change could not be logged, so it was not applied.',
    ])
  })

  it('a setter-only change that fails to log is reverted without any self-generated line', async () => {
    const f = fakeWriterAdmin({ ...base, is_self_generated: null, self_generated_source: null }, { signed: true, auditFails: true })
    await saveDealSaleCredit(f.admin, { orgId: 'org', opportunityId: 'o1', actor: superAdmin, next: { setterUserId: null }, reason: 'x' })
    expect(f.row.setter_user_id).toBe('s')
    expect(f.activities).toEqual([])
  })
})
