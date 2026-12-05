/** @jest-environment node */
/**
 * A rep signs once: the adopted signature is saved to THEIR OWN profile (users.ui_prefs.repSignature; a drawn PNG in the files
 * bucket at their own path) and comes back prefilled. Nobody can save one for someone else.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-a'
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
let db: ReturnType<typeof createFakeDb>
const stored = new Map<string, Buffer>()
let me = { id: 'u1', org_id: ORG, full_name: 'Nathan Hall', ui_prefs: null as Record<string, unknown> | null }
let supportMarker: unknown = undefined

function seed() {
  db = createFakeDb(
    { users: [{ id: 'u1', org_id: ORG, full_name: 'Nathan Hall', ui_prefs: null }, { id: 'u2', org_id: ORG, full_name: 'Other Rep', ui_prefs: null }] },
    {
      rpc: {
        set_user_ui_pref: (a, tables) => {
          const row = tables.users.find((u) => u.id === a.p_user && u.org_id === a.p_org)
          if (!row) return false
          row.ui_prefs = { ...((row.ui_prefs as Record<string, unknown>) ?? {}), [a.p_key as string]: a.p_value }
          return true
        },
      },
    }
  )
}
const admin = () => ({
  ...(db.client as any),
  from: (t: string) => (db.client as any).from(t),
  rpc: (n: string, a: Record<string, unknown>) => (db.client as any).rpc(n, a),
  storage: {
    from: () => ({
      upload: async (p: string, bytes: Buffer) => { stored.set(p, bytes); return { error: null } },
      download: async (p: string) => (stored.has(p) ? { data: new Blob([new Uint8Array(stored.get(p) as Buffer)]), error: null } : { data: null, error: { message: 'not found' } }),
    }),
  },
})
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => admin() }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ profile: me, support: supportMarker }) }))

import { cleanRepSignatureInput, loadRepSignature, parseSavedRepSignature, repSignaturePath, saveRepSignature } from '@/lib/rep-signature'
import { GET, PUT } from '@/app/api/me/signature/route'

beforeEach(() => {
  supportMarker = undefined
  stored.clear()
  seed()
  me = { id: 'u1', org_id: ORG, full_name: 'Nathan Hall', ui_prefs: null }
})
const userRow = (id: string) => db.tables.users.find((u) => u.id === id) as { ui_prefs: Record<string, unknown> | null }
const put = (body: unknown) => PUT(new Request('https://acme.example.test/api/me/signature', { method: 'PUT', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }, body: JSON.stringify(body) }))

describe('input', () => {
  it('needs a name and a method; a drawn one needs a real PNG', () => {
    expect(cleanRepSignatureInput({ method: 'typed' })).toEqual({ error: 'Enter your name' })
    expect(cleanRepSignatureInput({ name: 'N', method: 'scribble' })).toEqual({ error: 'Say how the signature was made' })
    expect(cleanRepSignatureInput({ name: 'N', method: 'drawn', image: 'data:image/png;base64,AAAA' })).toEqual({ error: 'Draw your signature' })
    expect(cleanRepSignatureInput({ name: ' Nathan Hall ', title: ' Owner ', method: 'typed', image: PNG })).toEqual({ name: 'Nathan Hall', title: 'Owner', method: 'typed', image: null })
  })
  it('a saved drawn record must point at the person\'s own path', () => {
    const who = { id: 'u1', org_id: ORG }
    expect(parseSavedRepSignature({ repSignature: { name: 'N', method: 'drawn', path: 'org/org-a/users/u2/signature.png' } }, who)).toBeNull()
    expect(parseSavedRepSignature({ repSignature: { name: 'N', method: 'drawn', path: repSignaturePath(who) } }, who)?.path).toBe(repSignaturePath(who))
    expect(parseSavedRepSignature(null, who)).toBeNull()
  })
})

describe('saved once, reused', () => {
  it('nothing saved: the profile name, no signature', async () => {
    expect(await loadRepSignature(admin() as never, me)).toEqual({ name: 'Nathan Hall', title: null, method: null, image: null })
  })

  it('a typed signature keeps no image (the page draws the name again)', async () => {
    expect((await saveRepSignature(admin() as never, me, { name: 'Nathan Hall', title: 'Owner', method: 'typed', image: null })).ok).toBe(true)
    expect(stored.size).toBe(0)
    const view = await loadRepSignature(admin() as never, { ...me, ui_prefs: userRow('u1').ui_prefs })
    expect(view).toEqual({ name: 'Nathan Hall', title: 'Owner', method: 'typed', image: null })
  })

  it('a drawn signature comes back as the same PNG', async () => {
    expect((await saveRepSignature(admin() as never, me, { name: 'Nathan Hall', title: null, method: 'drawn', image: PNG })).ok).toBe(true)
    expect(Array.from(stored.keys())).toEqual(['org/org-a/users/u1/signature.png'])
    const view = await loadRepSignature(admin() as never, { ...me, ui_prefs: userRow('u1').ui_prefs })
    expect(view.method).toBe('drawn')
    expect(view.image).toBe(PNG)
  })
})

describe('/api/me/signature', () => {
  it('PUT writes only the signed-in person, whatever user id the body names', async () => {
    const res = await put({ userId: 'u2', id: 'u2', name: 'Nathan Hall', title: 'Owner', method: 'drawn', image: PNG })
    expect(res.status).toBe(200)
    expect(userRow('u1').ui_prefs?.repSignature).toMatchObject({ name: 'Nathan Hall', method: 'drawn', path: 'org/org-a/users/u1/signature.png' })
    expect(userRow('u2').ui_prefs).toBeNull()
    expect(Array.from(stored.keys())).toEqual(['org/org-a/users/u1/signature.png'])
  })

  it('PUT refuses a cross-site write and a bad body', async () => {
    const cross = await PUT(new Request('https://acme.example.test/api/me/signature', { method: 'PUT', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site', origin: 'https://evil.test' }, body: JSON.stringify({ name: 'N', method: 'typed' }) }))
    expect(cross.status).toBe(403)
    expect((await put({ name: '', method: 'typed' })).status).toBe(400)
    expect(userRow('u1').ui_prefs).toBeNull()
  })

  it('PUT is refused inside a support session, before anything is uploaded', async () => {
    supportMarker = { staffId: 's1', level: 'full' }
    const res = await put({ name: 'Nathan Hall', method: 'drawn', image: PNG })
    expect(res.status).toBe(403)
    expect(stored.size).toBe(0)
    expect(userRow('u1').ui_prefs).toBeNull()
  })

  it('GET returns the person\'s own saved signature', async () => {
    await put({ name: 'Nathan Hall', title: 'Owner', method: 'typed' })
    me = { ...me, ui_prefs: userRow('u1').ui_prefs }
    const body = await (await GET()).json()
    expect(body).toEqual({ name: 'Nathan Hall', title: 'Owner', method: 'typed', image: null })
  })
})
