/** @jest-environment node */
/**
 * POST /api/contracts/create takes an opportunityId from the request. It must belong to the caller's
 * org before the route voids pending contracts, saves sale credit or inserts the new contract.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

let authResult: unknown = null
jest.mock('@/lib/auth', () => ({
  requireAuthApi: jest.fn(async () => {
    if (!authResult) throw new Error('Unauthorized')
    return authResult
  }),
}))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: jest.fn(async () => false) }))
jest.mock('nodemailer', () => ({ __esModule: true, default: { createTransport: () => ({ sendMail: jest.fn() }) } }))
jest.mock('@/lib/crm-email-from', () => ({ getCrmEmailFrom: () => 'crm@example.test' }))

let db: ReturnType<typeof createFakeDb>
/** When set, an insert into order_form_contracts whose row has `roof_color` fails with this error (migration not applied). */
let colorInsertError: { code: string; message: string } | null = null
/** Same for `scope_of_work` (migration 202612070010 not applied). */
let scopeInsertError: { code: string; message: string } | null = null
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    ...(db.client as any),
    from: (t: string) => {
      const b = (db.client as any).from(t)
      if (t !== 'order_form_contracts') return b
      return new Proxy(b, {
        get: (target, k: string) => {
          const v = target[k]
          // The route's column probe (select 'scope_of_work') fails the same way while the migration is missing.
          if (k === 'select' && scopeInsertError) {
            return (cols: string, ...rest: unknown[]) => {
              if (String(cols) !== 'scope_of_work') return v.call(target, cols, ...rest)
              const p: any = new Proxy(function () {}, {
                get: (_t, key) => (key === 'then' ? (res: (x: unknown) => void) => res({ data: null, error: scopeInsertError, count: null }) : () => p),
              })
              return p
            }
          }
          if (k !== 'insert') return typeof v === 'function' ? v.bind(target) : v
          return (row: any) => {
            const fail = (colorInsertError && row && 'roof_color' in row && colorInsertError) || (scopeInsertError && row && 'scope_of_work' in row && scopeInsertError)
            if (fail) {
              const p: any = new Proxy(function () {}, {
                get: (_t, key) => (key === 'then' ? (res: (x: unknown) => void) => res({ data: null, error: fail, count: null }) : () => p),
              })
              return p
            }
            return v.call(target, row)
          }
        },
      })
    },
  }),
}))

import { POST } from '@/app/api/contracts/create/route'

const admin = {
  authUser: { id: 'u-a', email: null },
  profile: { id: 'u-a', org_id: 'org-a', role: 'admin', is_super_admin: false },
}
const body = (opportunityId: string) => ({
  opportunityId,
  agreementType: 'contingency',
  customerName: 'Pat Homeowner',
  projectAddress: '1 Main St',
  repName: 'Rep',
  repSignature: 'data:image/png;base64,xx',
})
const post = (b: unknown) =>
  POST(
    new Request('https://crm.example/api/contracts/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(b),
    }) as never
  )

beforeEach(() => {
  colorInsertError = null
  scopeInsertError = null
  authResult = admin
  db = createFakeDb({
    orgs: [{ id: 'org-a', original_brand: true }, { id: 'org-b', original_brand: true }],
    opportunities: [
      { id: 'opp-a', org_id: 'org-a' },
      { id: 'opp-b', org_id: 'org-b' },
    ],
    order_form_contracts: [
      { id: 'c-b', org_id: 'org-b', opportunity_id: 'opp-b', agreement_type: 'contingency', status: 'pending_customer' },
    ],
    activities: [],
  })
})

test('an opportunity from another org → 404 and nothing written', async () => {
  const res = await post(body('opp-b'))
  expect(res.status).toBe(404)
  expect(db.writes).toEqual([])
  expect(db.tables.order_form_contracts).toEqual([
    expect.objectContaining({ id: 'c-b', status: 'pending_customer' }),
  ])
})

test('an unknown opportunity → 404 and nothing written', async () => {
  const res = await post(body('opp-missing'))
  expect(res.status).toBe(404)
  expect(db.writes).toEqual([])
})

test('same-org opportunity still creates the contract', async () => {
  const res = await post(body('opp-a'))
  expect(res.status).toBe(200)
  const inserted = db.writes.find((w) => w.table === 'order_form_contracts' && w.op === 'insert')
  expect(inserted?.rows[0]).toMatchObject({ org_id: 'org-a', opportunity_id: 'opp-a' })
})

test('no session → 401', async () => {
  authResult = null
  const res = await post(body('opp-a'))
  expect(res.status).toBe(401)
})

describe('roof color on the installation agreement (2026-11-12)', () => {
  const install = (over: Record<string, unknown> = {}) => ({ ...body('opp-a'), agreementType: 'installation', projectCost: 15000, ...over })
  const written = () => db.writes.find((w) => w.table === 'order_form_contracts' && w.op === 'insert')

  test('an installation agreement with no color is refused and nothing is written', async () => {
    for (const roofColor of [undefined, '', '   ']) {
      const res = await post(install({ roofColor }))
      expect(res.status).toBe(400)
    }
    expect(written()).toBeUndefined()
  })

  test('the typed color is stored trimmed', async () => {
    const res = await post(install({ roofColor: '  IKO Dynasty — Granite Black ' }))
    expect(res.status).toBe(200)
    expect(written()?.rows[0]).toMatchObject({ roof_color: 'IKO Dynasty — Granite Black' })
  })

  test('an installation agreement is created with no roofingMaterial, and the legacy column is no longer written', async () => {
    const res = await post(install({ roofColor: 'IKO Dynasty — Blackstone' }))
    expect(res.status).toBe(200)
    expect(written()?.rows[0]).not.toHaveProperty('roofing_material')
    // an old client that still sends it changes nothing
    db.writes.length = 0
    expect((await post(install({ roofColor: 'IKO Dynasty — Blackstone', roofingMaterial: 'Architectural Shingles' }))).status).toBe(200)
    expect(written()?.rows[0]).not.toHaveProperty('roofing_material')
  })

  test('repair and contingency agreements take no color (stored null even if sent)', async () => {
    expect((await post({ ...body('opp-a'), roofColor: 'Black' })).status).toBe(200)
    expect(written()?.rows[0]).not.toHaveProperty('roof_color')
    db.writes.length = 0
    expect((await post({ ...body('opp-a'), agreementType: 'repair', projectCost: 900, roofColor: 'Black' })).status).toBe(200)
    expect(written()?.rows[0]).not.toHaveProperty('roof_color')
  })

  test.each([
    ['42703', 'column "roof_color" of relation "order_form_contracts" does not exist'],
    ['PGRST204', "Could not find the 'roof_color' column of 'order_form_contracts' in the schema cache"],
  ])('a missing roof_color column (%s) retries without it and the contract is still created', async (code, message) => {
    colorInsertError = { code, message }
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const res = await post(install({ roofColor: 'Black' }))
    expect(res.status).toBe(200)
    expect(warn).toHaveBeenCalled()
    expect(written()?.rows[0]).not.toHaveProperty('roof_color')
    expect(db.tables.order_form_contracts.some((r: any) => r.org_id === 'org-a' && r.agreement_type === 'installation')).toBe(true)
    warn.mockRestore()
  })

  test('an unrelated insert error is not retried', async () => {
    colorInsertError = { code: '42703', message: 'column "something_else" does not exist' }
    const err = jest.spyOn(console, 'error').mockImplementation(() => {})
    expect((await post(install({ roofColor: 'Black' }))).status).toBe(500)
    err.mockRestore()
  })
})

describe('scope of work from the quote (2026-12-07)', () => {
  const install = (over: Record<string, unknown> = {}) => ({ ...body('opp-a'), agreementType: 'installation', projectCost: 15000, roofColor: 'Black', ...over })
  const written = () => db.writes.find((w) => w.table === 'order_form_contracts' && w.op === 'insert')

  test('saved on create: line breaks and indentation kept, Windows line ends and blank ends cleaned', async () => {
    const res = await post(install({ scopeOfWork: '\r\n\r\nTear-off 32.5 SQ\r\n  - Replace decking as needed   \r\n\tFraming repair\r\n\r\n' }))
    expect(res.status).toBe(200)
    expect(written()?.rows[0]).toMatchObject({ scope_of_work: 'Tear-off 32.5 SQ\n  - Replace decking as needed\n    Framing repair' })
  })

  test('a repair agreement carries it too', async () => {
    expect((await post({ ...body('opp-a'), agreementType: 'repair', projectCost: 900, scopeOfWork: 'Replace 3 pipe boots' })).status).toBe(200)
    expect(written()?.rows[0]).toMatchObject({ scope_of_work: 'Replace 3 pipe boots' })
  })

  test('a contingency agreement never stores one; blank sends no key', async () => {
    expect((await post({ ...body('opp-a'), scopeOfWork: 'Tear-off' })).status).toBe(200)
    expect(written()?.rows[0]).not.toHaveProperty('scope_of_work')
    db.writes.length = 0
    expect((await post(install({ scopeOfWork: '  \n \n' }))).status).toBe(200)
    expect(written()?.rows[0]).not.toHaveProperty('scope_of_work')
  })

  test('over the cap: 400 and nothing written', async () => {
    const res = await post(install({ scopeOfWork: 'x'.repeat(20001) }))
    expect(res.status).toBe(400)
    expect(written()).toBeUndefined()
  })

  test('missing scope_of_work column + a scope: 503, nothing written (pending agreement not voided)', async () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => {})
    db.tables.order_form_contracts.push({ id: 'c-a', org_id: 'org-a', opportunity_id: 'opp-a', agreement_type: 'installation', status: 'pending_customer' })
    scopeInsertError = { code: 'PGRST204', message: "Could not find the 'scope_of_work' column of 'order_form_contracts' in the schema cache" }
    const res = await post(install({ scopeOfWork: 'Tear-off' }))
    expect(res.status).toBe(503)
    expect((await res.json()).error).toBe("Scope of work can't be saved yet. Ask an admin, or clear the scope to send without it.")
    expect(db.writes).toEqual([])
    expect(db.tables.order_form_contracts.find((r: any) => r.id === 'c-a')?.status).toBe('pending_customer')
    err.mockRestore()
  })

  test('probe fails closed: a transient read error with a scope → 503 before sale credit or void', async () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => {})
    db.tables.order_form_contracts.push({ id: 'c-a', org_id: 'org-a', opportunity_id: 'opp-a', agreement_type: 'installation', status: 'pending_customer' })
    scopeInsertError = { code: '57014', message: 'canceling statement due to statement timeout' }
    const res = await post(install({ scopeOfWork: 'Tear-off', saleCredit: { closerUserId: 'u-a', isSelfGenerated: true } }))
    expect(res.status).toBe(503)
    expect(db.writes).toEqual([])
    expect(db.tables.order_form_contracts.find((r: any) => r.id === 'c-a')?.status).toBe('pending_customer')
    err.mockRestore()
  })

  test('missing scope_of_work column + blank scope: sends as before (with the roof_color retry still working)', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    scopeInsertError = { code: '42703', message: 'column "scope_of_work" of relation "order_form_contracts" does not exist' }
    expect((await post(install({ scopeOfWork: '  ' }))).status).toBe(200)
    expect(written()?.rows[0]).not.toHaveProperty('scope_of_work')
    db.writes.length = 0
    colorInsertError = { code: '42703', message: 'column "roof_color" of relation "order_form_contracts" does not exist' }
    expect((await post(install({ scopeOfWork: '' }))).status).toBe(200)
    expect(written()?.rows[0]).not.toHaveProperty('roof_color')
    warn.mockRestore()
  })

  test('the cap counts the cleaned text: leading tabs expanded past the cap (5,000 tabs = 20,001 chars) → 400', async () => {
    const res = await post(install({ scopeOfWork: '\t'.repeat(5000) + 'b' }))
    expect(res.status).toBe(400)
  })

  test('stored folded: fractions, primes, check marks, emoji', async () => {
    expect((await post(install({ scopeOfWork: '✓ 2⅝" nails, 6′ x 8″ 👍' }))).status).toBe(200)
    expect(written()?.rows[0]).toMatchObject({ scope_of_work: `- 2 5/8" nails, 6' x 8"` })
  })
})

test('fails closed: an unreadable company row refuses the contract and writes nothing', async () => {
  db.tables.orgs.length = 0
  const err = jest.spyOn(console, 'error').mockImplementation(() => {})
  const res = await post(body('opp-a'))
  expect(res.status).toBe(503)
  expect(db.writes).toEqual([])
  err.mockRestore()
})
