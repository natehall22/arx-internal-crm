/**
 * QuickBooks outbox: ONE helper family in lib/integrations.ts (`enqueueCustomerUpserted`, `enqueuePaymentRecorded`,
 * `enqueueRecordEvent`) and a closed list of callers. A new caller must be added here on purpose (docs/quickbooks-sync.md):
 *  - customer.upserted — contract signing (`enrichCustomerFromContract`), and a customer edit (PATCH /api/customers/[id]) only when qb_links shows the customer was already sent;
 *  - payment.recorded/refunded — `recordJobPayment` (job payments) and the customer-invoice payment/refund writers in lib/invoices.ts;
 *  - invoice.upserted/voided — job sale amount (`syncJobSaleAndCommissionBase`), invoice send/void (lib/invoices.ts), job cancel;
 *  - bill.recorded/voided — purchase-order bill record/void (lib/purchase-orders-db.ts).
 */
import fs from 'fs'
import path from 'path'

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name === '__tests__' || e.name === 'test-helpers' || e.name === 'node_modules') continue
      sourceFiles(rel, out)
    } else if (/\.(ts|tsx)$/.test(e.name)) out.push(rel)
  }
  return out
}
const ALL = ['app', 'lib', 'components'].flatMap((d) => sourceFiles(d))
const callersOf = (name: string) => ALL.filter((f) => f !== 'lib/integrations.ts' && new RegExp(`(?<!function )\\b${name}\\(`).test(read(f))).sort()

describe('QuickBooks outbox: who can enqueue', () => {
  it('only contract signing queues a customer, and a later customer edit re-queues one already sent to QuickBooks', () => {
    expect(callersOf('enqueueCustomerUpserted')).toEqual(['app/api/customers/[id]/route.ts', 'lib/customers.ts'])
    const patch = read('app/api/customers/[id]/route.ts')
    expect(patch.indexOf("get('customers', params.id, 'Customer')")).toBeGreaterThan(-1)
    expect(patch.indexOf("get('customers', params.id, 'Customer')")).toBeLessThan(patch.indexOf('enqueueCustomerUpserted('))
    const src = read('lib/customers.ts')
    const upsert = src.slice(src.indexOf('export async function upsertCustomer'), src.indexOf('export async function enrichCustomerFromContract'))
    expect(upsert).not.toMatch(/enqueue/)
    expect(callersOf('enrichCustomerFromContract')).toEqual(['app/api/contracts/sign/route.ts'])
  })

  it.each([
    'lib/repair-order-form-project.ts',
    'app/api/admin/backfill-customers/route.ts',
    'app/api/customers/link/route.ts',
    'lib/customer-file/ensure-customer.ts',
  ])('%s creates customers without touching the outbox', (file) => {
    const src = read(file)
    expect(src).toMatch(/upsertCustomer\(/)
    expect(src).not.toMatch(/lib\/integrations|enqueue[A-Z]/)
  })

  it('payments are queued only by the payment writers', () => {
    expect(callersOf('enqueuePaymentRecorded')).toEqual(['lib/invoices.ts', 'lib/job-payment-record.ts'])
    expect(callersOf('recordJobPayment').sort()).toEqual(expect.arrayContaining(['app/api/ops/jobs/[id]/payments/route.ts']))
  })

  it('invoice and bill events are queued only from their own writers', () => {
    expect(callersOf('enqueueRecordEvent')).toEqual([
      'app/api/ops/jobs/[id]/cancel/route.ts',
      'lib/bill-entry-db.ts',
      'lib/invoices.ts',
      'lib/job-commission-base.ts',
      'lib/purchase-orders-db.ts',
      // Only the "voided" line of a bill that is still there, so an owner has something to skip.
      'lib/quickbooks/handlers.ts',
    ])
  })

  it('the raw enqueue is called only by the helper family and the sweep (it checks the company switch and a skipped line)', () => {
    expect(callersOf('enqueueIntegrationEvent')).toEqual(['lib/quickbooks/sweep.ts'])
    const lib = read('lib/integrations.ts')
    const fn = lib.slice(lib.indexOf('export async function enqueueIntegrationEvent'), lib.indexOf('export async function enqueueCustomerUpserted'))
    expect(fn).toMatch(/loadOrgFeatures/)
    expect(fn).toMatch(/skipped_by/)
  })

  it('the unused worker stubs stay gone and the helpers never throw into a money write', () => {
    const lib = read('lib/integrations.ts')
    expect(lib).not.toMatch(/getPendingOutboxEvents|markEventCompleted|markEventFailed/)
    const fn = lib.slice(lib.indexOf('export async function enqueueRecordEvent'))
    expect(fn).toMatch(/catch/)
  })

  it('the dead admin Integrations screen (it read a table that does not exist) stays deleted', () => {
    expect(fs.existsSync(path.join(ROOT, 'app/admin/integrations'))).toBe(false)
    expect(fs.existsSync(path.join(ROOT, 'app/api/admin/integrations'))).toBe(false)
    for (const f of ALL) expect(`${f}: ${/\/admin\/integrations|from\('integrations'\)/.test(read(f))}`).toBe(`${f}: false`)
  })
})

describe('the SQL job payment writer respects the QuickBooks switch', () => {
  const sql = fs.readFileSync(path.join(ROOT, 'supabase/migrations/202611210030_record_job_payment_quickbooks_switch.sql'), 'utf8')
  it('returns before the outbox insert unless features.quickbooks is true; the payment insert comes first', () => {
    const insertPay = sql.indexOf('insert into public.job_payments')
    const gate = sql.indexOf("settings->'features'->>'quickbooks'")
    const outbox = sql.indexOf('insert into public.integration_outbox')
    expect(insertPay).toBeGreaterThan(-1)
    expect(insertPay).toBeLessThan(gate)
    expect(gate).toBeLessThan(outbox)
    expect(sql.slice(gate, outbox)).toMatch(/return jsonb_build_object\('payment'/)
  })
  it('keeps the signature and service-role-only grants of the original', () => {
    expect(sql).toMatch(/revoke all on function public\.record_job_payment\(uuid, uuid, date, integer, text, text, text, text, uuid, text, text\) from public, anon, authenticated/)
    expect(sql).toMatch(/grant execute on function public\.record_job_payment\([^)]*\) to service_role/)
  })
})
