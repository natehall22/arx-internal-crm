/** @jest-environment node */
/** A signed contract waiting for the office is on Today's one "Needs you" list until it is a sale, and only for people who can finish it. */
import { loadTodayQueues } from '@/lib/needs-doing'
import { spotsOfHref } from '@/lib/needs-target'
import { buildNeedsYouList } from '@/lib/needs-you-strip'
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { loadContractsToFinishQueue } from '@/lib/today'

type Row = Record<string, unknown>
const file = (over: Row = {}) => ({ id: 'f', org_id: 'o', opportunity_id: 'd', tag: 'contract', project_id: null, storage_path: 'org/o/new.pdf', file_name: 'signed.pdf', created_at: '2026-12-20T15:00:00Z', ...over })
const db = (over: Record<string, Row[]> = {}) =>
  createFakeDb(
    {
      files: [file()], opportunities: [{ id: 'd', org_id: 'o', status: 'open', address_text: '9 Oak St', customer_id: 'c', lead_id: null }], customers: [{ id: 'c', org_id: 'o', name: 'Pat Doe' }], leads: [],
      order_form_contracts: [], projects: [], production_jobs: [], ...over,
    },
    { relations: { opportunities: { customers: { table: 'customers', fk: 'customer_id' }, leads: { table: 'leads', fk: 'lead_id' } } } }
  )
const load = async (over: Record<string, Row[]> = {}, org = 'o') => loadContractsToFinishQueue(db(over).client as never, org)

it('lists the deal once, with a link that lands on its contract card', async () => {
  const q = await load({ files: [file(), file({ id: 'f2', storage_path: 'org/o/old.pdf', created_at: '2026-12-01T15:00:00Z' })] })
  expect(q).toMatchObject({ id: 'contracts-to-finish', count: 1, items: [{ id: 'd', title: 'Pat Doe', detail: '9 Oak St · uploaded Dec 20' }] })
  const { rows } = buildNeedsYouList({ queues: [q], health: null, strip: [], caps: { edit: false, billing: false } as never })
  expect(rows).toEqual([expect.objectContaining({ sentence: 'Pat Doe: signed contract waiting for its price or credit' })])
  const href = rows[0].action!.href
  expect(href).toMatch(/^\/opportunities\/d\?fix=row&.*#contract-section$/)
  expect(spotsOfHref(href)).toEqual(['contract:d'])
})

it('goes away when the sale is recorded, signed another way, voided, lost, or the job exists or was cancelled; another company never sees it', async () => {
  const k = { id: 'k', org_id: 'o', opportunity_id: 'd', agreement_type: 'installation', status: 'completed', pdf_storage_path: 'x' }
  const project = [{ id: 'p', org_id: 'o', opportunity_id: 'd' }]
  const gone: Array<[string, Record<string, Row[]>]> = [
    ['finished', { files: [file({ project_id: 'p' })] }],
    ['signed or recorded', { order_form_contracts: [k] }],
    ['voided', { order_form_contracts: [{ ...k, status: 'voided', pdf_storage_path: 'org/o/new.pdf' }] }],
    ['lost', { opportunities: [{ id: 'd', org_id: 'o', status: 'lost' }] }],
    ['job', { projects: project, production_jobs: [{ id: 'j', org_id: 'o', project_id: 'p', status: 'sold' }] }],
    ['job cancelled', { projects: project, production_jobs: [{ id: 'j', org_id: 'o', project_id: 'p', status: 'cancelled' }] }],
    ['deal deleted', { opportunities: [] }],
  ]
  for (const [why, over] of gone) expect([why, (await load(over)).count]).toEqual([why, 0])
  expect((await load({}, 'other')).count).toBe(0)
  // An older signed form, an earlier voided sale, or an insurance contingency does not hide the new file.
  expect((await load({ order_form_contracts: [{ ...k, status: 'voided' }, { ...k, id: 'c', agreement_type: 'contingency' }] })).count).toBe(1)
})

it('only people who may type the price and settle the credit get it; a failed read says so', async () => {
  const ask = async (role: string, names: string[], over: Row = {}, client: unknown = db().client) => {
    const perms = { fullAccess: over.full === true, permissionNames: new Set(names), denied: new Set((over.denied as string[]) ?? []) }
    const profile = { id: 'u', org_id: 'o', role, is_super_admin: over.super === true, active: true, category_limit: null }
    const ctx = { kind: 'closer', perms, orgProfile: { features: {}, today: { hidden: [], order: [], texts: {} }, terms: { job: 'Job', install: 'Install' } } }
    return (await loadTodayQueues(client as never, profile as never, ctx as never, new Set(['contracts-to-finish']))).queues.map((q) => [q.id, q.count, q.empty.includes('couldn’t load')])
  }
  const seen = [['contracts-to-finish', 1, false]]
  expect(await ask('operations', ['money:record'])).toEqual(seen)
  expect(await ask('admin', [], { full: true })).toEqual(seen)
  expect(await ask('sales_rep', [], { full: true, super: true })).toEqual(seen)
  for (const [role, names, over] of [['operations', [], {}], ['sales_rep', [], {}], ['sales_manager', ['money:record'], {}], ['setter', [], {}], ['admin', [], { full: true, denied: ['money:record'] }]] as Array<[string, string[], Row]>) expect([role, await ask(role, names, over)]).toEqual([role, []])
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  expect(await ask('admin', [], { full: true }, { from: () => { throw new Error('down') } })).toEqual([['contracts-to-finish', 0, true]])
})
