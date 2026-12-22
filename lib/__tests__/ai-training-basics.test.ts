/** @jest-environment node */
/**
 * Groundwork for The Gopher (2026-12-22): draft feedback is company-scoped and idempotent, the training permission
 * defaults ON (an explicit off is respected), only platform staff can read or change it, and the connector's proposal
 * audit row carries the change id so its outcome can be linked.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

import { recordAiFeedback } from '@/lib/ai/feedback'
import { aiTrainingAllowed, listAiTraining } from '@/lib/ai/training'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG_A = 'aaaaaaaa-0000-4000-8000-0000000000aa'
const ORG_B = 'bbbbbbbb-0000-4000-8000-0000000000bb'

function seedDb() {
  return createFakeDb({
    ai_audit_log: [
      { id: 101, org_id: ORG_A, user_id: 'u-a', tool: 'ai:notes_summary', result: 'ok' },
      { id: 102, org_id: ORG_A, user_id: 'u-a', tool: 'ai:notes_summary', result: 'error' },
      { id: 103, org_id: ORG_A, user_id: 'u-a', tool: 'get_customer', result: 'ok' },
      { id: 201, org_id: ORG_B, user_id: 'u-b', tool: 'ai:notes_summary', result: 'ok' },
    ],
    ai_message_feedback: [],
  })
}

describe('recordAiFeedback', () => {
  it('saves thumbs + reason on the caller’s own draft, in their company', async () => {
    const db = seedDb()
    const r = await recordAiFeedback(db.client as never, { orgId: ORG_A, userId: 'u-a' }, { runId: 101, rating: 'down', reason: '  missed\nthe permit  ' })
    expect(r).toEqual({ ok: true })
    expect(db.tables.ai_message_feedback).toHaveLength(1)
    expect(db.tables.ai_message_feedback[0]).toMatchObject({ org_id: ORG_A, user_id: 'u-a', audit_id: 101, rating: 'down', reason: 'missed the permit' })
  })

  it('double tap / retry and a later outcome land on ONE row', async () => {
    const db = seedDb()
    const who = { orgId: ORG_A, userId: 'u-a' }
    await recordAiFeedback(db.client as never, who, { runId: 101, rating: 'up' })
    await recordAiFeedback(db.client as never, who, { runId: '101', rating: 'up' })
    await recordAiFeedback(db.client as never, who, { runId: 101, outcome: 'used_edited' })
    expect(db.tables.ai_message_feedback).toHaveLength(1)
    expect(db.tables.ai_message_feedback[0]).toMatchObject({ rating: 'up', outcome: 'used_edited', audit_id: 101 })
  })

  it('another company’s run, someone else’s run, a refused run or a connector call = not found; nothing written', async () => {
    const db = seedDb()
    expect(await recordAiFeedback(db.client as never, { orgId: ORG_A, userId: 'u-a' }, { runId: 201, rating: 'up' })).toMatchObject({ ok: false, status: 404 })
    expect(await recordAiFeedback(db.client as never, { orgId: ORG_B, userId: 'u-b' }, { runId: 101, rating: 'up' })).toMatchObject({ ok: false, status: 404 })
    expect(await recordAiFeedback(db.client as never, { orgId: ORG_A, userId: 'u-other' }, { runId: 101, rating: 'up' })).toMatchObject({ ok: false, status: 404 })
    expect(await recordAiFeedback(db.client as never, { orgId: ORG_A, userId: 'u-a' }, { runId: 102, rating: 'up' })).toMatchObject({ ok: false, status: 404 })
    expect(await recordAiFeedback(db.client as never, { orgId: ORG_A, userId: 'u-a' }, { runId: 103, rating: 'up' })).toMatchObject({ ok: false, status: 404 })
    expect(db.tables.ai_message_feedback).toHaveLength(0)
  })

  it('bad input is refused', async () => {
    const db = seedDb()
    const who = { orgId: ORG_A, userId: 'u-a' }
    expect(await recordAiFeedback(db.client as never, who, { runId: 'x', rating: 'up' })).toMatchObject({ status: 400 })
    expect(await recordAiFeedback(db.client as never, who, { runId: 101, rating: 'meh' })).toMatchObject({ status: 400 })
    expect(await recordAiFeedback(db.client as never, who, { runId: 101, outcome: 'shipped' })).toMatchObject({ status: 400 })
    expect(await recordAiFeedback(db.client as never, who, { runId: 101, reason: 'only a reason' })).toMatchObject({ status: 400 })
  })

  it('before the migration (missing column) the answer is 503 not_ready', async () => {
    const db = seedDb()
    const client = {
      from: (t: string) => {
        if (t !== 'ai_message_feedback') return (db.client as unknown as { from: (x: string) => unknown }).from(t)
        return { upsert: () => ({ then: (ok: (v: unknown) => unknown) => ok({ data: null, error: { code: 'PGRST204', message: 'column audit_id not found' } }) }) }
      },
    }
    expect(await recordAiFeedback(client as never, { orgId: ORG_A, userId: 'u-a' }, { runId: 101, rating: 'up' })).toMatchObject({ ok: false, status: 503, code: 'not_ready' })
  })
})

function stubRead(result: { data: unknown; error: unknown }) {
  const q: Record<string, unknown> = {}
  q.select = () => q
  q.eq = () => q
  q.maybeSingle = async () => result
  q.then = (ok: (v: unknown) => unknown) => ok(result)
  return { from: () => q, rpc: jest.fn(async () => ({ data: null, error: null })) }
}

describe('training permission (The Gopher)', () => {
  it('defaults ON for every company (no row); an explicit off is respected; other companies are unaffected', async () => {
    const db = createFakeDb({ ai_training_consent: [{ org_id: ORG_B, allowed: false, staff_user_id: 's' }] })
    expect(await aiTrainingAllowed(db.client as never, ORG_A)).toBe(true)
    expect(await aiTrainingAllowed(db.client as never, ORG_B)).toBe(false)
    const all = await listAiTraining(db.client as never)
    expect(all.get(ORG_A)).toBeUndefined()
    expect(all.get(ORG_B)).toBe(false)
  })

  it('table not there yet = default ON; any other read error fails CLOSED', async () => {
    expect(await aiTrainingAllowed(stubRead({ data: null, error: { code: 'PGRST205' } }) as never, ORG_A)).toBe(true)
    expect(await aiTrainingAllowed(stubRead({ data: null, error: { code: '57014', message: 'timeout' } }) as never, ORG_A)).toBe(false)
  })

  it('setAiTraining calls the one SQL writer and validates the value', async () => {
    const { setAiTraining } = jest.requireActual('@/lib/ai/training') as typeof import('@/lib/ai/training')
    const c = stubRead({ data: null, error: null })
    expect(await setAiTraining(c as never, { orgId: ORG_A, staffUserId: 'staff-1', allowed: 'no' })).toMatchObject({ ok: false, status: 400 })
    expect(await setAiTraining(c as never, { orgId: ORG_A, staffUserId: 'staff-1', allowed: false })).toEqual({ ok: true, allowed: false })
    expect(c.rpc).toHaveBeenCalledWith('set_ai_training', { p_org: ORG_A, p_staff: 'staff-1', p_allowed: false })
  })
})

const staff = { isStaff: false }
const mockSet = jest.fn(async (_a: unknown, c: { allowed: unknown }) => ({ ok: true as const, allowed: c.allowed as boolean }))
jest.mock('@/lib/support/staff', () => ({
  requirePlatformStaffApi: async () => {
    const { NextResponse } = require('next/server')
    return staff.isStaff ? { ctx: { authUser: { id: 'staff-1' } } } : { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  },
}))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
jest.mock('@/lib/support/plans', () => ({ listPlanCompanies: async () => [{ orgId: ORG_A, aiTraining: true }], setPlanEntitlement: async () => ({ ok: true, entitlements: {} }) }))
jest.mock('@/lib/ai/training', () => ({ ...jest.requireActual('@/lib/ai/training'), setAiTraining: (a: unknown, c: { allowed: unknown }) => mockSet(a, c) }))

describe('only the platform sets it (/support -> Plans)', () => {
  const route = () => require('@/app/api/support/plans/route') as typeof import('@/app/api/support/plans/route')
  const patch = (body: unknown) => new Request('https://crm.example.com/api/support/plans', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

  beforeEach(() => mockSet.mockClear())

  it('a client company owner (not platform staff) can neither read nor write it', async () => {
    staff.isStaff = false
    expect((await route().GET(new Request('https://crm.example.com/api/support/plans'))).status).toBe(404)
    expect((await route().PATCH(patch({ orgId: ORG_A, aiTraining: false }))).status).toBe(404)
    expect(mockSet).not.toHaveBeenCalled()
  })

  it('platform staff can read and turn it off', async () => {
    staff.isStaff = true
    const list = await (await route().GET(new Request('https://crm.example.com/api/support/plans'))).json()
    expect(list.companies[0].aiTraining).toBe(true)
    const res = await route().PATCH(patch({ orgId: ORG_A, aiTraining: false }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, aiTraining: false })
    expect(mockSet).toHaveBeenCalledWith(expect.anything(), { orgId: ORG_A, staffUserId: 'staff-1', allowed: false })
  })

  it('no company-facing settings, features or save route knows the setting', () => {
    const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
    for (const p of ['lib/org-settings.ts', 'lib/org-features.ts', 'app/api/admin/settings/route.ts', 'app/admin/settings/page.tsx']) {
      expect(read(p)).not.toMatch(/aiTraining|ai_training/)
    }
  })
})

describe('connector proposals link to their outcome', () => {
  it('the proposal result’s recordIds lead with the change id (audited by mcp.ts)', () => {
    const src = readFileSync(join(process.cwd(), 'lib/ai-connector/changes.ts'), 'utf8')
    expect(src).toContain('recordIds: [id, ...preview.recordIds]')
  })
})
