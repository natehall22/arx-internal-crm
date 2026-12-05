import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { postMessage } from '@/lib/threads/post-message'
import { audienceAfterCustomerSend, composerReplyStart, customerNotice, customerReplyLine, customerReplyStart, defaultAudience, INTERNAL_NOTICE, isCustomerThreadMessage, writableAudiences, type ThreadViewer } from '@/lib/threads/visibility'

const ORG = 'org1'
const mk = (o: Partial<ThreadViewer> & { userId: string }): ThreadViewer => ({
  orgId: ORG, ownerLike: false, jobBoard: false, jobEdit: false, jobFinancials: false, managerLike: false, closerLike: false, setterLike: false, pricingBarred: false, ...o,
})
const V = {
  owner: mk({ userId: 'owner', ownerLike: true, jobBoard: true, jobEdit: true }),
  setter: mk({ userId: 'setter', setterLike: true, pricingBarred: true }),
}
const users = [
  { id: 'owner', full_name: 'Nathan Hall', email: 'n@x.com', active: true, role: 'admin', custom_role_id: null, is_super_admin: true, org_id: ORG },
  { id: 'setter', full_name: 'Jordan Setter', email: 'j@x.com', active: true, role: 'setter', custom_role_id: null, is_super_admin: false, org_id: ORG },
]
const deal = { id: 'd1', owner_user_id: 'setter', setter_user_id: 'setter', customer_id: 'c1', lead_id: null }
const db0 = (settings: Record<string, unknown>) => createFakeDb({ users, orgs: [{ id: ORG, settings }], opportunities: [{ org_id: ORG, ...deal }], activities: [], threads: [], thread_members: [] })
const portalOn = { features: { customerPortal: true } }

function addParent(db: ReturnType<typeof db0>, p: Record<string, unknown>) {
  db.tables.activities.push({ id: 'p1', org_id: ORG, opportunity_id: 'd1', customer_id: 'c1', user_id: null, type: 'text', body: 'Help', audience: 'team', origin: 'customer_portal', created_at: '2026-12-03T15:00:00Z', ...p })
}
const post = (db: ReturnType<typeof db0>, who: keyof typeof V, draft: Record<string, unknown>) =>
  postMessage(db.client as never, { id: V[who].userId, org_id: ORG, role: 'x' }, deal, { body: 'We will be there around 4pm', ...draft } as never, { viewer: V[who] })

describe('reply audience: the customer wrote through the portal', () => {
  it('a reply to a customer-portal message defaults to "customer" (the Precision bug: it used to stay team)', async () => {
    const db = db0(portalOn)
    addParent(db, {})
    const r = await post(db, 'owner', { replyToId: 'p1' })
    expect(r.ok && r.message.audience).toBe('customer')
  })
  it('the composer sends audience "customer" explicitly: honoured; picking Team stays internal', async () => {
    const db = db0(portalOn)
    addParent(db, {})
    const c = await post(db, 'owner', { replyToId: 'p1', audience: 'customer' })
    expect(c.ok && c.message.audience).toBe('customer')
    const t = await post(db, 'owner', { replyToId: 'p1', audience: 'team' })
    expect(t.ok && t.message.audience).toBe('team')
  })
  it('a text from the customer (origin sms) counts the same way', async () => {
    const db = db0(portalOn)
    addParent(db, { origin: 'sms' })
    const r = await post(db, 'owner', { replyToId: 'p1' })
    expect(r.ok && r.message.audience).toBe('customer')
  })
  it('a reply to a customer-audience message defaults to customer', async () => {
    const db = db0(portalOn)
    addParent(db, { origin: 'human', user_id: 'owner', type: 'note', audience: 'customer' })
    const r = await post(db, 'owner', { replyToId: 'p1' })
    expect(r.ok && r.message.audience).toBe('customer')
  })
  it('a reply to a normal team note stays team, and inherits a production parent', async () => {
    const db = db0(portalOn)
    addParent(db, { origin: 'human', user_id: 'owner', type: 'note', audience: 'team', body: 'internal' })
    const r = await post(db, 'owner', { replyToId: 'p1' })
    expect(r.ok && r.message.audience).toBe('team')
    const db2 = db0(portalOn)
    addParent(db2, { origin: 'human', user_id: 'owner', type: 'note', audience: 'production', body: 'ops' })
    const r2 = await post(db2, 'owner', { replyToId: 'p1', audience: 'customer' })
    expect(r2.ok && r2.message.audience).toBe('production') // a normal note's audience is never overridden by the draft
  })
  it('feature gate: with portal, customer emails and texting all off the reply stays internal (default and explicit)', async () => {
    const db = db0({})
    addParent(db, {})
    const r = await post(db, 'owner', { replyToId: 'p1' })
    expect(r.ok && r.message.audience).toBe('team')
    const x = await post(db, 'owner', { replyToId: 'p1', audience: 'customer' })
    expect(x.ok).toBe(false)
    expect(!x.ok && x.status).toBe(403)
  })
  it('permission gate: a field role never gets the customer default or can pick it', async () => {
    const db = db0(portalOn)
    addParent(db, {})
    const r = await post(db, 'setter', { replyToId: 'p1' })
    expect(r.ok && r.message.audience).toBe('team')
    const x = await post(db, 'setter', { replyToId: 'p1', audience: 'customer' })
    expect(x.ok).toBe(false)
  })
  it('no customer on the deal: the default stays internal instead of failing', async () => {
    const db = db0(portalOn)
    addParent(db, {})
    const r = await postMessage(db.client as never, { id: 'owner', org_id: ORG, role: 'x' }, { ...deal, customer_id: null }, { body: 'x', replyToId: 'p1' }, { viewer: V.owner })
    expect(r.ok && r.message.audience).toBe('team')
  })
  it('the portal shows the reply (audience customer) — the whole point', async () => {
    const db = db0(portalOn)
    addParent(db, {})
    const r = await post(db, 'owner', { replyToId: 'p1' })
    if (!r.ok) throw new Error('x')
    const row = db.tables.activities.find((a) => a.id === r.message.id)
    expect(row).toMatchObject({ audience: 'customer', origin: 'human' })
  })
})

describe('review fixes', () => {
  it('M1: a portal / sms message re-filed to production, sales or crew is NOT a customer thread; the reply inherits and the draft cannot widen it', async () => {
    for (const aud of ['production', 'sales', 'crew']) {
      expect(isCustomerThreadMessage({ audience: aud as never, via: 'portal' })).toBe(false)
      expect(customerReplyStart({ audience: aud as never, via: 'sms' }, ['team', 'customer'])).toBeNull()
    }
    const db = db0(portalOn)
    addParent(db, { audience: 'production' })
    const r = await post(db, 'owner', { replyToId: 'p1', audience: 'customer' })
    expect(r.ok && r.message.audience).toBe('production')
    const d = await post(db, 'owner', { replyToId: 'p1' })
    expect(d.ok && d.message.audience).toBe('production')
  })
  it('M2: tapping Reply never flips a typed draft or a picked audience; an empty untouched composer starts as customer', () => {
    const parent = { audience: 'team' as const, via: 'portal' as const }
    expect(composerReplyStart(parent, ['team', 'customer'], true, true)).toBe('customer')
    expect(composerReplyStart(parent, ['team', 'customer'], true, false)).toBeNull()
    expect(composerReplyStart(parent, ['team'], true, true)).toBeNull()
    expect(composerReplyStart(parent, ['team', 'customer'], false, true)).toBeNull()
  })
  it('M3: the wording never promises what will not happen', () => {
    expect(customerReplyLine(true, { portal: false, email: true })).not.toMatch(/portal/)
    expect(customerReplyLine(true, { portal: false, email: false })).not.toMatch(/portal|email/i)
    expect(customerReplyLine(true, { portal: true, email: false })).toMatch(/portal/)
    expect(customerReplyLine(false, { portal: true, email: true })).toMatch(/won't see/)
    expect(customerNotice({ portal: false, email: false })).not.toMatch(/get an email|by email\./)
    expect(customerNotice({ portal: false, email: false })).toMatch(/nothing is emailed/)
  })
})

describe('N1: back to the starting audience', () => {
  it('customer, however chosen, resets to the start; other audiences are left alone', () => {
    expect(audienceAfterCustomerSend('customer', 'team', ['team', 'customer'])).toBe('team')
    expect(audienceAfterCustomerSend('customer', 'production', ['team', 'production', 'customer'])).toBe('production')
    expect(audienceAfterCustomerSend('customer', 'production', ['team', 'customer'])).toBe('team')
    expect(audienceAfterCustomerSend('sales', 'team', ['team', 'sales', 'customer'])).toBe('sales')
  })
  it('the reply line drops "pick Text" once Text is ticked', () => {
    expect(customerReplyLine(true, { portal: false, email: false })).toMatch(/pick Text/)
    expect(customerReplyLine(true, { portal: false, email: false, byText: true })).not.toMatch(/pick Text/)
    expect(customerReplyLine(true, { portal: false, email: false, byText: true })).toMatch(/by text/)
  })
})

describe('reply audience helpers (the composer uses the same functions)', () => {
  it('customerReplyStart: customer only when writable has it, never for a normal note', () => {
    expect(customerReplyStart({ audience: 'team', via: 'portal' }, ['team', 'customer'])).toBe('customer')
    expect(customerReplyStart({ audience: 'team', via: 'portal' }, ['team'])).toBe('team')
    expect(customerReplyStart({ audience: 'customer' }, ['team', 'customer'])).toBe('customer')
    expect(customerReplyStart({ audience: 'team', via: null }, ['team', 'customer'])).toBeNull()
    expect(customerReplyStart({ audience: 'team', via: 'portal' }, ['team', 'customer'], false)).toBe('team')
    expect(isCustomerThreadMessage(null)).toBe(false)
  })
  it('writable has customer only for non-field roles with the channel on', () => {
    const dealRef = { owner_user_id: 'setter', setter_user_id: 'setter', closer_user_ids: [], extra_user_ids: [] }
    expect(writableAudiences(V.owner, dealRef, true)).toContain('customer')
    expect(writableAudiences(V.owner, dealRef, false)).not.toContain('customer')
    expect(defaultAudience(V.setter, { surface: 'other', replyTo: { audience: 'team', via: 'portal' }, customerChannel: true }, dealRef)).toBe('team')
  })
  it('composer wording says plainly who sees it', () => {
    expect(customerNotice({ portal: true, email: true })).toMatch(/portal and get an email/)
    expect(customerNotice({ portal: true, email: false })).toMatch(/No email goes out/)
    expect(customerNotice({ portal: false, email: true })).toMatch(/by email/)
    expect(INTERNAL_NOTICE).toMatch(/customer won't see/)
  })
})
