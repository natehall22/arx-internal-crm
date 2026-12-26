/** @jest-environment node */
// The owner switch (owners only, refuses until the migration is there, written only at path ['quotePricing']) and the send gates.
import fs from 'fs'
import path from 'path'

let who = { id: 'own1', org_id: 'org-1', role: 'admin', is_super_admin: true as boolean }
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: who.id }, profile: who }) }))
jest.mock('@/lib/online-payments/access', () => ({ crossSiteWrite: () => false }))
import { createFakeDb } from '@/lib/test-helpers/fake-db'
let db = createFakeDb({ orgs: [{ id: 'org-1', settings: {} }], proposals: [], proposal_price_changes: [] }, {
  rpc: {
    merge_org_settings: (args, tables) => {
      const org = tables.orgs.find((o) => o.id === args.p_org_id)!
      const key = (args.p_path as string[])[0]
      const settings = { ...(org.settings as Record<string, unknown>) }
      settings[key] = { ...((settings[key] as object) ?? {}), ...(args.p_set as object) }
      org.settings = settings
      return { data: null, error: null }
    },
  },
})
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
import { GET, PATCH } from '@/app/api/admin/quote-pricing/route'
import { mergeOrgSettings } from '@/lib/org-settings'

const patch = (settings: unknown) => PATCH(new Request('http://x.test/api/admin/quote-pricing', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ settings }) }))

describe('Settings → Price lock', () => {
  it('nothing stored reads as OFF', async () => {
    const body = await (await GET()).json()
    expect(body.settings).toMatchObject({ lockPrices: false })
  })
  it('only an owner changes it', async () => {
    who = { ...who, role: 'operations', is_super_admin: false }
    expect((await patch({ lockPrices: true })).status).toBe(403)
    expect((await GET()).status).toBe(403)
    who = { ...who, role: 'admin', is_super_admin: true }
  })
  it('turns on and saves the band at path quotePricing', async () => {
    expect((await patch({ lockPrices: true, repBandPercent: 7 })).status).toBe(200)
    expect((db.tables.orgs[0].settings as { quotePricing: unknown }).quotePricing).toMatchObject({ lockPrices: true, repBandPercent: 7 })
  })
  it('refuses a bad band and a top-level write of the key', async () => {
    expect((await patch({ repBandPercent: 50 })).status).toBe(400)
    expect(await mergeOrgSettings(db.client, 'org-1', { quotePricing: { lockPrices: true } })).toEqual({ error: expect.stringContaining('quotePricing') })
  })
  it('refuses to turn on until migration 202612030020 is applied', async () => {
    const client = db.client as unknown as { from: (t: string) => unknown }
    const from = client.from.bind(client)
    const saved = db
    db = { ...saved, client: { ...client, from: (t: string) => (t === 'proposal_price_changes' ? { select: () => ({ eq: () => ({ limit: async () => ({ data: null, error: { code: '42P01', message: 'relation does not exist' } }) }) }) } : from(t)) } } as never
    const res = await patch({ lockPrices: true })
    db = saved
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('price_lock_not_ready')
  })
})

describe('every way a quote goes out asks the gate', () => {
  const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8')
  it.each([
    'app/api/proposals/[id]/quote-link/route.ts',
    'app/api/proposals/[id]/route.ts',
  ])('%s calls quotePriceBlock', (file) => {
    expect(read(file)).toContain('quotePriceBlock(')
  })
  it('an agreement, sent or uploaded signed, asks it through the one agreement check', () => {
    expect(read('lib/quotes/agreement-price.ts')).toContain('quotePriceBlock(')
    for (const f of ['app/api/contracts/create/route.ts', 'lib/contracts/uploaded-contract.ts']) {
      expect(read(f)).toContain('quotePriceRefusal(')
      expect(read(f)).toContain('agreementAmountRefusal(')
    }
  })
  it('the builder save settles the price state and never stores list_price / price_reason with the lock off', () => {
    // POST creates through THE proposal writer (lib/proposals/create-proposal.ts, which holds the lock helpers); PUT stays in the route.
    const route = read('app/api/proposals/builder/route.ts')
    const writer = read('lib/proposals/create-proposal.ts')
    expect(writer).toContain('settlePriceState')
    expect(writer).toContain('withoutLockFields(')
    expect(route).toContain('settleAndGate(')
    expect(route).toContain('withoutLockFields(')
  })
})
