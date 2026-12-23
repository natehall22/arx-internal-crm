/** @jest-environment node */
import { NextRequest } from 'next/server'

let role = 'admin'
const updates: Array<Record<string, unknown>> = []
const rpcs: Array<{ fn: string; args: Record<string, unknown> }> = []

jest.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) } }),
}))
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args })
      return { data: null, error: null }
    },
    from: (table: string) => {
      const q: Record<string, unknown> = {
        select: () => q,
        eq: () => q,
        single: async () =>
          table === 'users'
            ? { data: { org_id: 'org-1', role, is_super_admin: false, active: true }, error: null }
            : { data: { settings: { keep: 1 } }, error: null },
        // The sign-in gate's own read (lib/supabase/active-session.ts): the same row.
        maybeSingle: async () => (q.single as () => Promise<unknown>)(),
        update: (row: Record<string, unknown>) => {
          updates.push(row)
          return { eq: async () => ({ error: null }) }
        },
      }
      return q
    },
  }),
}))

import { PATCH } from '@/app/api/admin/settings/route'

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://ref.supabase.co'
const cookie = `sb-ref-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 't' }))}`
const patch = (body: unknown) =>
  PATCH(new NextRequest('https://crm.example/api/admin/settings', { method: 'PATCH', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) }))

beforeEach(() => {
  role = 'admin'
  updates.length = 0
  rpcs.length = 0
})

it('saves the nail rates through merge_org_settings at [materialsOrder]; blank removes the key', async () => {
  const res = await patch({ type: 'materials_coverage', starter_lf_per_bundle: '', coilNailSqPerBox: '25', capNailSqPerBox: '' })
  expect(res.status).toBe(200)
  expect(rpcs).toEqual([
    { fn: 'merge_org_settings', args: { p_org_id: 'org-1', p_path: ['materialsOrder'], p_set: { coilNailSqPerBox: 25 }, p_remove: ['capNailSqPerBox'] } },
  ])
  // the settings JSON is never rewritten whole by this save (only the old coverage columns are)
  expect(updates.every((u) => !('settings' in u))).toBe(true)
})

it('a bad rate refuses the whole save before anything is written', async () => {
  const res = await patch({ type: 'materials_coverage', coilNailSqPerBox: '-2' })
  expect(res.status).toBe(400)
  expect(updates).toEqual([])
  expect(rpcs).toEqual([])
})

it('people outside the settings gate are refused', async () => {
  role = 'setter'
  expect((await patch({ type: 'materials_coverage', coilNailSqPerBox: '25' })).status).toBe(403)
  expect(rpcs).toEqual([])
})
