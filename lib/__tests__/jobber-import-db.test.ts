/**
 * Move from Jobber end to end on the in-memory database (lib/test-helpers/fake-db.ts): upload → check → import, a second
 * import of the same files, then "Undo" of the SECOND import — the first import's rows must all still be there (an
 * unchanged row is not the second run's to delete). The SQL functions are stood in for here; their real rules run in
 * supabase/tests/jobber_import.test.sql.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { addFile, autopayCustomers, checkRun, importBatch, loadJobberHistory, loadRun, openRun, reconcileRun, startFullAfterPilot, startImport, startUndo, undoBatch, updateDraft } from '@/lib/jobber-import/db'
import { loadOnlinePayments } from '@/lib/online-payments/accounts'

jest.mock('@/lib/online-payments/accounts', () => ({ loadOnlinePayments: jest.fn() }))

type Row = Record<string, unknown>
const ORG = '00000000-0000-0000-0000-0000000000a1'
const USER = '00000000-0000-0000-0000-0000000000u1'

const PRODUCTS = 'Name,Description,Unit Price,Unit cost,Taxable,Category,Active\nWeekly mowing,Mow,45,18,false,Service,true\n'
const INVOICES =
  'Invoice #,Client name,Client email,Subject,Issued date,Due date,Status,Line items,Total ($),Balance ($),Tax amount ($)\n' +
  '1042,Jane Smith,jane@example.com,Mowing,11/01/2025,11/15/2025,Awaiting Payment,"Weekly mowing (4, $180.00)",$180.00,$80.00,$0.00\n'

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null) || (typeof a !== 'object' && Number(a) === Number(b) && a !== '' && b !== '')

function world(seed: Record<string, Row[]> = {}) {
  return createFakeDb(
    {
      orgs: [{ id: ORG, timezone: 'America/New_York', settings: {} }],
      users: [{ id: USER, org_id: ORG, role: 'admin', is_super_admin: true, active: true }],
      pricebooks: [{ id: 'pb-1', org_id: ORG, name: 'Price book', is_default: true }],
      customers: [],
      job_invoices: [],
      job_invoice_items: [],
      pricebook_items: [],
      import_runs: [],
      import_run_files: [],
      import_run_items: [],
      ...seed,
    },
    {
      rpc: {
        property_address_keys: (a) => (a.p as string[]).map((x) => x.toLowerCase()),
        import_run_claim: (a, t) => {
          const mine = t.import_run_items.filter((i) => i.org_id === a.p_org && i.run_id === a.p_run)
          const pending = mine.filter((i) => i.status === 'pending')
          if (!pending.length) return []
          const rank = Math.min(...pending.map((i) => Number(i.rank)))
          if (mine.some((i) => i.status === 'working' && Number(i.rank) < rank)) return []
          const take = pending.filter((i) => i.rank === rank).sort((x, y) => Number(x.seq) - Number(y.seq)).slice(0, Number(a.p_limit))
          for (const i of take) Object.assign(i, { status: 'working', claimed_at: new Date().toISOString() })
          return take.map((i) => ({ ...i }))
        },
        import_undo_row: (a, t) => {
          const rows = t[a.p_table as string] ?? []
          const row = rows.find((r) => r.id === a.p_id && r.org_id === a.p_org)
          if (!row) return 'gone'
          for (const [k, v] of Object.entries((a.p_applied as Row) ?? {})) if (!same(row[k], v)) return 'changed'
          const refs: Record<string, Array<[string, string]>> = { customers: [['job_invoices', 'customer_id'], ['properties', 'customer_id']], job_invoices: [['invoice_payments', 'invoice_id']] }
          for (const [tb, col] of refs[a.p_table as string] ?? []) if ((t[tb] ?? []).some((r) => r[col] === a.p_id)) return 'in_use'
          t[a.p_table as string] = rows.filter((r) => r !== row)
          if (a.p_table === 'job_invoices') t.job_invoice_items = t.job_invoice_items.filter((r) => r.invoice_id !== a.p_id)
          return 'deleted'
        },
        import_revert_row: (a, t) => {
          const row = (t[a.p_table as string] ?? []).find((r) => r.id === a.p_id && r.org_id === a.p_org)
          if (!row) return 'gone'
          for (const [k, v] of Object.entries((a.p_applied as Row) ?? {})) if (!same(row[k], v)) return 'changed'
          for (const [k, v] of Object.entries((a.p_before as Row) ?? {})) if (k !== 'id' && k !== 'org_id' && k in (a.p_applied as Row)) row[k] = v
          return 'reverted'
        },
      },
    }
  )
}

async function runImport(db: ReturnType<typeof world>) {
  const admin = db.client as never
  const opened = await openRun(admin, ORG, USER)
  if (!opened.ok) throw new Error(opened.error)
  let run = opened.run
  for (const [name, text] of [['products.csv', PRODUCTS], ['invoices.csv', INVOICES]]) {
    const r = await addFile(admin, ORG, run, name, text)
    if (!r.ok) throw new Error(r.error)
  }
  for (let i = 0; i < 20; i++) {
    run = (await loadRun(admin, ORG, run.id))!
    const c = await checkRun(admin, ORG, run)
    if (!c.ok) throw new Error(c.error)
    if (c.done) break
  }
  run = (await loadRun(admin, ORG, run.id))!
  const s = await startImport(admin, ORG, run)
  if (!s.ok) throw new Error(s.error)
  for (let i = 0; i < 20; i++) {
    run = (await loadRun(admin, ORG, run.id))!
    const b = await importBatch(admin, ORG, USER, run)
    if (!b.ok) throw new Error(b.error)
    if (b.finished) break
  }
  return (await loadRun(admin, ORG, run.id))!
}

describe('Move from Jobber — import, re-run, undo', () => {
  it('first import makes the rows; paid in Jobber is paid_outside, never a payment', async () => {
    const db = world()
    const run = await runImport(db)
    expect(run.status).toBe('done')
    expect(db.tables.customers).toHaveLength(1)
    expect(db.tables.pricebook_items).toHaveLength(1)
    expect(db.tables.job_invoices).toHaveLength(1)
    expect(db.tables.job_invoices[0]).toMatchObject({ invoice_number: '1042', status: 'partially_paid', total_cents: 18000, paid_outside_cents: 10000, import_source_id: 'invoice:1042' })
    expect(db.tables.job_payments ?? []).toHaveLength(0)
  })

  it('a second import of the same files changes nothing and its undo leaves the first import intact', async () => {
    const db = world()
    await runImport(db)
    const before = JSON.stringify({ c: db.tables.customers, p: db.tables.pricebook_items, i: db.tables.job_invoices, items: db.tables.job_invoice_items })
    const second = await runImport(db)
    expect(db.tables.customers).toHaveLength(1)
    expect(db.tables.job_invoices).toHaveLength(1)
    const admin = db.client as never
    const u = await startUndo(admin, ORG, second)
    expect(u.ok).toBe(true)
    let r = (await loadRun(admin, ORG, second.id))!
    for (let i = 0; i < 10; i++) {
      const b = await undoBatch(admin, ORG, r)
      if (!b.ok) throw new Error(b.error)
      if (b.finished) break
      r = (await loadRun(admin, ORG, second.id))!
    }
    expect(JSON.stringify({ c: db.tables.customers, p: db.tables.pricebook_items, i: db.tables.job_invoices, items: db.tables.job_invoice_items })).toBe(before)
  })

  it('an invoice renamed J-<n> (your number was taken) stays J-<n> on a re-run', async () => {
    const db = world({ job_invoices: [{ id: 'mine', org_id: ORG, invoice_number: '1042', status: 'sent', total_cents: 5 }] })
    await runImport(db)
    const imported = () => db.tables.job_invoices.find((i) => i.import_source_id === 'invoice:1042')!
    expect(imported().invoice_number).toBe('J-1042')
    await runImport(db)
    expect(imported().invoice_number).toBe('J-1042')
    expect(db.tables.job_invoices.filter((i) => i.import_source_id === 'invoice:1042')).toHaveLength(1)
  })

  it('undo of the only import removes what it made', async () => {
    const db = world()
    const run = await runImport(db)
    const admin = db.client as never
    await startUndo(admin, ORG, run)
    let r = (await loadRun(admin, ORG, run.id))!
    for (let i = 0; i < 10; i++) {
      const b = await undoBatch(admin, ORG, r)
      if (!b.ok) throw new Error(b.error)
      if (b.finished) break
      r = (await loadRun(admin, ORG, run.id))!
    }
    expect(db.tables.customers).toHaveLength(0)
    expect(db.tables.job_invoices).toHaveLength(0)
    expect(db.tables.pricebook_items).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// Lawn additions (2026-12-04): pilot then full, visit history + notes undone with the import, reconciliation, autopay list.
// ---------------------------------------------------------------------------------------------------------------------

const LAWN_CLIENTS =
  'J-ID,Display Name,E-mails,Service Street 1,Service City,Service State,Service Zip code,Notes,Automatic payments\n' +
  Array.from({ length: 22 }, (_, i) => `${i + 1}_1,Client ${i + 1},c${i + 1}@x.com,${i + 1} Elm St,Panacea,FL,32346,Gate ${i + 1},${i === 0 ? 'Yes' : 'No'}\n`).join('')
const LAWN_RECUR =
  'Job #,Job title,Client name,Client email,Service street,Service city,Billing type,Visits assigned to,Line items,Total ($),Schedule start date,Visit frequency\n' +
  '11,Mowing,Client 1,c1@x.com,1 Elm St,Panacea,Per visit,Crew A,"Mow (1, $45.00)",$45.00,04/01/2025,Weekly\n' +
  '22,Mowing,Client 22,c22@x.com,22 Elm St,Panacea,Per visit,Crew A,"Mow (1, $45.00)",$45.00,04/01/2025,Weekly\n'
const LAWN_VISITS = 'Job #,Date,Visit title,Client name,Visit completed,Assigned to\n11,04/01/2025,Mowing,Client 1,Yes,Crew A\n11,04/08/2025,Mowing,Client 1,Yes,Crew A\n'
const LAWN_INV =
  'Invoice #,Client name,Client email,Status,Total ($),Balance ($)\n' +
  Array.from({ length: 22 }, (_, i) => `${500 + i},Client ${i + 1},c${i + 1}@x.com,${i % 2 ? 'Paid' : 'Awaiting Payment'},$100.00,${i % 2 ? '$0.00' : '$60.00'}\n`).join('')

function lawnWorld() {
  return world({
    org_trades: [{ id: 't1', org_id: ORG, slug: 'lawn', label: 'Lawn care', active: true, sort: 1 }],
    sub_contractors: [
      { id: '00000000-0000-0000-0000-0000000000c1', org_id: ORG, company_name: 'Crew A', active: true },
      { id: '00000000-0000-0000-0000-0000000000c2', org_id: ORG, company_name: 'Crew B', active: true },
    ],
    properties: [],
    service_plans: [],
    custom_field_definitions: [],
  })
}

async function lawnImport(db: ReturnType<typeof world>, opts: { pilot?: boolean; from?: Awaited<ReturnType<typeof loadRun>>; extra?: Array<[string, string]> } = {}) {
  const admin = db.client as never
  let run
  if (opts.from) {
    const r = await startFullAfterPilot(admin, ORG, USER, opts.from)
    if (!r.ok) throw new Error(r.error)
    run = r.run
  } else {
    const opened = await openRun(admin, ORG, USER)
    if (!opened.ok) throw new Error(opened.error)
    run = opened.run
    for (const [name, text] of [['clients.csv', LAWN_CLIENTS], ['recurring.csv', LAWN_RECUR], ['visits.csv', LAWN_VISITS], ['invoices.csv', LAWN_INV], ...(opts.extra ?? [])]) {
      const a = await addFile(admin, ORG, run, name, text)
      if (!a.ok) throw new Error(a.error)
    }
    const u = await updateDraft(admin, ORG, run, { options: { trade: 'lawn', pilot: opts.pilot === true } })
    if (!u.ok) throw new Error(u.error)
  }
  for (let i = 0; i < 30; i++) {
    run = (await loadRun(admin, ORG, run.id))!
    const c = await checkRun(admin, ORG, run)
    if (!c.ok) throw new Error(c.error)
    if (c.done) break
  }
  run = (await loadRun(admin, ORG, run.id))!
  const s = await startImport(admin, ORG, run)
  if (!s.ok) throw new Error(s.error)
  for (let i = 0; i < 40; i++) {
    run = (await loadRun(admin, ORG, run.id))!
    const b = await importBatch(admin, ORG, USER, run)
    if (!b.ok) throw new Error(b.error)
    if (b.finished) break
  }
  return (await loadRun(admin, ORG, run.id))!
}

async function undoAll(db: ReturnType<typeof world>, run: Awaited<ReturnType<typeof loadRun>>) {
  const admin = db.client as never
  const u = await startUndo(admin, ORG, run!)
  if (!u.ok) throw new Error(u.error)
  for (let i = 0; i < 30; i++) {
    const r = (await loadRun(admin, ORG, run!.id))!
    const b = await undoBatch(admin, ORG, r)
    if (!b.ok) throw new Error(b.error)
    if (b.finished) break
  }
}

describe('Move from Jobber — lawn additions end to end', () => {
  beforeEach(() => (loadOnlinePayments as jest.Mock).mockResolvedValue({ featureOn: false, ready: false, settings: { autopay: false } }))

  it('pilot brings over 20 clients; running everyone after it adds the rest and never duplicates', async () => {
    const db = lawnWorld()
    const pilot = await lawnImport(db, { pilot: true })
    expect(pilot.status).toBe('done')
    expect(db.tables.customers).toHaveLength(20)
    expect(db.tables.job_invoices).toHaveLength(20)
    expect(db.tables.service_plans).toHaveLength(1)
    const full = await lawnImport(db, { from: pilot })
    expect(full.options.pilot).toBe(false)
    expect(db.tables.customers).toHaveLength(22)
    expect(new Set(db.tables.customers.map((c) => c.import_source_id)).size).toBe(22)
    expect(db.tables.job_invoices).toHaveLength(22)
    expect(db.tables.service_plans).toHaveLength(2)
  })

  it('pilot → full run → owner edits crew and price → re-run with an extra file: the edits survive (review M4)', async () => {
    const db = lawnWorld()
    const pilot = await lawnImport(db, { pilot: true })
    await lawnImport(db, { from: pilot })
    const plan = () => db.tables.service_plans.find((p) => p.import_source_id === 'job:11')!
    const customer = () => db.tables.customers.find((c) => c.import_source_id === '1')!
    // The owner reviews the plan: other crew, new price; and renames the customer.
    Object.assign(plan(), { default_sub_id: '00000000-0000-0000-0000-0000000000c2', price: 55 })
    Object.assign(customer(), { name: 'Client One (Mrs)' })
    const third = await lawnImport(db, { extra: [['products.csv', PRODUCTS]] })
    expect(third.status).toBe('done')
    expect(plan()).toMatchObject({ default_sub_id: '00000000-0000-0000-0000-0000000000c2', price: 55 })
    expect(customer().name).toBe('Client One (Mrs)')
    expect(db.tables.service_plans).toHaveLength(2)
    expect(db.tables.customers).toHaveLength(22)
    expect(db.tables.pricebook_items).toHaveLength(1)
    const kept = db.tables.import_run_items.filter((i) => i.run_id === third.id && i.status === 'skipped' && /Changed here/.test(String(i.error)))
    expect(kept.map((i) => i.source_id).sort()).toEqual(['1', 'job:11'])
    // A customer kept as it is still carries its invoices and plans on the re-run (nothing fails for it).
    expect(db.tables.import_run_items.filter((i) => i.run_id === third.id && i.status === 'failed')).toEqual([])
  })

  it('pilot → owner edits columns the create never recorded (taxable, weekday) → full run → re-run: both edits survive (review M4b)', async () => {
    const db = lawnWorld()
    const pilot = await lawnImport(db, { pilot: true })
    const plan = () => db.tables.service_plans.find((p) => p.import_source_id === 'job:11')!
    expect(plan()).toMatchObject({ taxable: false, preferred_weekday: 2 })
    Object.assign(plan(), { taxable: true, preferred_weekday: 4 })
    const full = await lawnImport(db, { from: pilot })
    expect(plan()).toMatchObject({ taxable: true, preferred_weekday: 4 })
    // The full run's snapshot does not claim the person's values.
    const snap = db.tables.import_run_items.find((i) => i.run_id === full.id && i.source_id === 'job:11')!.applied as Record<string, unknown>
    expect(snap).not.toHaveProperty('taxable')
    expect(snap).not.toHaveProperty('preferred_weekday')
    await lawnImport(db, { extra: [['products.csv', PRODUCTS]] })
    expect(plan()).toMatchObject({ taxable: true, preferred_weekday: 4 })
  })

  it('plan gets the matched crew; visit history is kept on the customer (no visits made); undo removes it all with the notes field', async () => {
    const db = lawnWorld()
    const run = await lawnImport(db)
    const plan = db.tables.service_plans.find((p) => p.import_source_id === 'job:11')!
    expect(plan).toMatchObject({ default_sub_id: '00000000-0000-0000-0000-0000000000c1', status: 'paused', price: 45 })
    expect(db.tables.work_orders ?? []).toHaveLength(0)
    const custId = db.tables.customers.find((c) => c.import_source_id === '1')!.id as string
    const history = await loadJobberHistory(db.client as never, ORG, custId)
    expect(history.find((h) => h.type === 'visits')).toMatchObject({ dates: { last_visit: '2025-04-08', first_visit: '2025-04-01' } })
    const notesField = db.tables.custom_field_definitions.find((d) => d.label === 'Notes from Jobber')!
    expect((db.tables.customers.find((c) => c.id === custId)!.custom_fields as Record<string, unknown>)[notesField.id as string]).toBe('Notes: Gate 1')
    await undoAll(db, run)
    expect(db.tables.customers).toHaveLength(0)
    expect(db.tables.service_plans).toHaveLength(0)
    expect(await loadJobberHistory(db.client as never, ORG, custId)).toEqual([])
  })

  it('reconciliation: files vs brought over, open invoices and total owed', async () => {
    const db = lawnWorld()
    const run = await lawnImport(db)
    const r = await reconcileRun(db.client as never, ORG, run)
    const row = (k: string) => r.rows.find((x) => x.key === k)!
    expect(row('clients')).toMatchObject({ files: 22, imported: 22 })
    expect(row('plans')).toMatchObject({ files: 2, imported: 2 })
    expect(row('invoices')).toMatchObject({ files: 22, imported: 22 })
    expect(row('openInvoices')).toMatchObject({ files: 11, imported: 11 })
    expect(row('owed')).toMatchObject({ files: 11 * 6000, imported: 11 * 6000, money: true })
    expect(r.pilot).toBe(false)
  })

  it('autopay list: listed, and "send card link" offered only when online payments + automatic payments are on', async () => {
    const db = lawnWorld()
    const run = await lawnImport(db)
    const off = await autopayCustomers(db.client as never, ORG, run.id)
    expect(off).toMatchObject({ available: false, featureOn: false })
    expect(off.customers.map((c) => c.name)).toEqual(['Client 1'])
    ;(loadOnlinePayments as jest.Mock).mockResolvedValue({ featureOn: true, ready: true, settings: { autopay: true } })
    expect((await autopayCustomers(db.client as never, ORG, run.id)).available).toBe(true)
    ;(loadOnlinePayments as jest.Mock).mockResolvedValue({ featureOn: true, ready: true, settings: { autopay: false } })
    expect(await autopayCustomers(db.client as never, ORG, run.id)).toMatchObject({ available: false, featureOn: true })
  })
})
