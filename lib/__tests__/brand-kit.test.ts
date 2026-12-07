/** @jest-environment node */
/**
 * The company brand kit (orgs.brand_kit, lib/org-brand-kit.ts): the one reader, the seed's JSON = the bundled source, the
 * deploy-order fallback for the original company only, logo paths fenced to the company's own folder.
 */
import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import path from 'path'

import { ORIGINAL_LOGO_MD5, originalBrandKitSeed } from '@/lib/brand-kit-original'
import { EMPTY_BRAND_KIT, legacyOriginalBrandKit, loadBrandKit, loadBrandKitSummary, parseBrandKit, resetBrandKitLogForTests, resolveBrandKit } from '@/lib/org-brand-kit'
import { kitLogoHref } from '@/lib/files/files-object'
import { loadDocumentLogoImage } from '@/lib/org-logo-serve'

const ROOT = path.resolve(__dirname, '..', '..')
const ARX = '9089d4ad-f46c-405b-9798-6751d45a7051'
const OTHER = '11111111-2222-4333-8444-555555555555'
const SEED_SQL = readFileSync(path.join(ROOT, 'supabase/data-fixes/2026-12-07_brand_kit_original_company.sql'), 'utf8')

const client = (results: Array<{ data: unknown; error: unknown }>) => {
  const selects: string[] = []
  return {
    selects,
    from: () => ({
      select: (cols: string) => {
        selects.push(cols)
        return { eq: () => ({ maybeSingle: async () => results.shift() ?? { data: null, error: null } }) }
      },
    }),
  }
}

describe('seed parity', () => {
  it("the data fix stores exactly the bundled source's JSON (lib/brand-kit-original.ts)", () => {
    const m = /\$kit\$\n([\s\S]*?)\n\$kit\$/.exec(SEED_SQL)
    expect(m).not.toBeNull()
    expect(JSON.parse(m![1].replace(/__ORG__/g, ARX))).toEqual(originalBrandKitSeed(ARX))
  })

  it('the seeded kit reads back as the bundled kit (wording identical; logos move into the company folder)', () => {
    const seeded = parseBrandKit(JSON.parse(JSON.stringify(originalBrandKitSeed(ARX))), ARX)
    const legacy = legacyOriginalBrandKit()
    const plain = (v: unknown) => JSON.parse(JSON.stringify(v))
    expect(plain(seeded.contractTerms)).toEqual(plain(legacy.contractTerms))
    expect(plain(seeded.proposalCopy)).toEqual(plain(legacy.proposalCopy))
    expect(plain(seeded.printCard)).toEqual(plain(legacy.printCard))
    expect(seeded.certificateSigner).toBe(legacy.certificateSigner)
    expect(seeded.whatsNewShots).toBe(true)
    expect(seeded.documentLogo).toEqual({ storagePath: `org/${ARX}/logo-document.png` })
    expect(seeded.reportLogo).toEqual({ storagePath: `org/${ARX}/logo-report.png` })
  })

  it('the md5 the seed and the upload script check are the bundled files', () => {
    const md5 = (f: string) => createHash('md5').update(readFileSync(path.join(ROOT, 'public', 'brand', f))).digest('hex')
    expect(md5('arx-shield.png')).toBe(ORIGINAL_LOGO_MD5.document)
    expect(md5('arx-report-logo.png')).toBe(ORIGINAL_LOGO_MD5.report)
    expect(SEED_SQL).toContain(ORIGINAL_LOGO_MD5.document)
    expect(SEED_SQL).toContain(ORIGINAL_LOGO_MD5.report)
  })
})

describe('resolveBrandKit / parseBrandKit', () => {
  it('fallback only for the original company with no kit stored; a stored kit is always the company’s own', () => {
    expect(resolveBrandKit({ brand_kit: null, original_brand: true }, ARX)).toEqual({ kit: legacyOriginalBrandKit(), legacy: true })
    expect(resolveBrandKit({ original_brand: true }, ARX).legacy).toBe(true) // column missing (before the migration)
    expect(resolveBrandKit({ brand_kit: { version: 1 }, original_brand: true }, ARX)).toEqual({ kit: EMPTY_BRAND_KIT, legacy: false })
    // a stored kit always carries `version` (the rule the light reader shares); without it the value is not a stored kit
    expect(resolveBrandKit({ brand_kit: {}, original_brand: true }, ARX).legacy).toBe(true)
    expect(resolveBrandKit({ brand_kit: { whatsNewShots: true }, original_brand: false }, OTHER)).toEqual({ kit: EMPTY_BRAND_KIT, legacy: false })
    for (const row of [null, undefined, { brand_kit: null }, { brand_kit: null, original_brand: false }]) {
      expect(resolveBrandKit(row as never, OTHER)).toEqual({ kit: EMPTY_BRAND_KIT, legacy: false })
    }
  })

  it('contract terms are all three or none; malformed entries refuse the whole set', () => {
    const ok = { installation: [{ title: 'S1', content: ['a'] }], contingency: ['c'], repair: ['r'] }
    expect(parseBrandKit({ contractTerms: ok }, OTHER).contractTerms).toEqual(ok)
    for (const bad of [
      { ...ok, repair: [] },
      { ...ok, contingency: undefined },
      { ...ok, installation: [{ title: '', content: ['a'] }] },
      { ...ok, installation: [{ title: 'S1', content: ['a', 7] }] },
      { ...ok, repair: ['x'.repeat(4001)] },
      'terms',
    ]) {
      expect(parseBrandKit({ contractTerms: bad }, OTHER).contractTerms).toBeNull()
    }
  })

  it('logo paths: only the company’s own logo-document / logo-report object', () => {
    expect(parseBrandKit({ documentLogo: `org/${OTHER}/logo-document.png?v=3` }, OTHER).documentLogo).toEqual({ storagePath: `org/${OTHER}/logo-document.png` })
    for (const bad of [`org/${ARX}/logo-document.png`, `org/${OTHER}/logo.png`, `org/${OTHER}/x/logo-document.png`, 'https://evil.example/logo-document.png', `org/${OTHER}/logo-report.png`]) {
      expect(parseBrandKit({ documentLogo: bad }, OTHER).documentLogo).toBeNull()
    }
    expect(parseBrandKit({ reportLogo: `org/${OTHER}/logo-report.jpg` }, OTHER).reportLogo).toEqual({ storagePath: `org/${OTHER}/logo-report.jpg` })
  })

  it('proposal copy: a partial kit prints only what it holds', () => {
    const c = parseBrandKit({ proposalCopy: { warranties: ['2-Year Labor'], waysToPay: { title: 'x' } } }, OTHER).proposalCopy
    expect(c).toEqual({ warranties: ['2-Year Labor'], waysToPay: null, insuranceNote: '' })
    expect(parseBrandKit({ proposalCopy: {} }, OTHER).proposalCopy).toBeNull()
  })
})

describe('loadBrandKit', () => {
  beforeEach(() => {
    resetBrandKitLogForTests()
    jest.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => jest.restoreAllMocks())

  it('reads the stored kit', async () => {
    const c = client([{ data: { brand_kit: originalBrandKitSeed(ARX), original_brand: true }, error: null }])
    const r = await loadBrandKit(c as never, ARX)
    expect(r.ok).toBe(true)
    expect(r.legacy).toBe(false)
    expect(r.kit.contractTerms).not.toBeNull()
    expect(console.error).not.toHaveBeenCalled()
  })

  it('before the migration: the original company keeps its bundled kit, loudly; others get nothing', async () => {
    const missing = { data: null, error: { code: '42703', message: 'column orgs.brand_kit does not exist' } }
    const arx = client([missing, { data: { original_brand: true }, error: null }])
    const r = await loadBrandKit(arx as never, ARX)
    expect(r).toEqual({ kit: legacyOriginalBrandKit(), ok: true, legacy: true })
    expect(arx.selects).toEqual(['brand_kit, original_brand', 'original_brand'])
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('202612070060'))
    // said once per process, not on every page
    await loadBrandKit(client([missing, { data: { original_brand: true }, error: null }]) as never, ARX)
    expect((console.error as jest.Mock).mock.calls.filter((c) => String(c[0]).includes('202612070060'))).toHaveLength(1)
    const other = client([missing, { data: { original_brand: false }, error: null }])
    expect(await loadBrandKit(other as never, OTHER)).toEqual({ kit: EMPTY_BRAND_KIT, ok: true, legacy: false })
  })

  it('an unreadable or missing org is the empty kit with ok: false (gates refuse)', async () => {
    const down = { data: null, error: { code: '500', message: 'down' } }
    expect(await loadBrandKit(client([down, down]) as never, ARX)).toEqual({ kit: EMPTY_BRAND_KIT, ok: false, legacy: false })
    expect(await loadBrandKit(client([{ data: null, error: null }]) as never, ARX)).toEqual({ kit: EMPTY_BRAND_KIT, ok: false, legacy: false })
    expect((await loadBrandKit(client([]) as never, null)).ok).toBe(false)
  })
})

describe('loadBrandKitSummary (per-page light read)', () => {
  beforeEach(() => {
    resetBrandKitLogForTests()
    jest.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => jest.restoreAllMocks())

  const TERMS = { installation: [{ title: 'S1', content: ['a'] }], contingency: ['c'], repair: ['r'] }

  it('the logo route reads only the version and logo paths; effective-permissions adds contractTerms alone', async () => {
    const row = { kit_version: 1, kit_contract_terms: TERMS, kit_document_logo: `org/${OTHER}/logo-document.png`, kit_report_logo: null, original_brand: false }
    const light = client([{ data: row, error: null }])
    expect(await loadBrandKitSummary(light as never, OTHER)).toEqual({ ok: true, legacy: false, hasContractTerms: false, documentLogo: { storagePath: `org/${OTHER}/logo-document.png` }, reportLogo: null })
    expect(light.selects[0]).not.toContain('contractTerms')
    expect(light.selects[0]).not.toMatch(/(^|, )brand_kit(,|$)/)
    const withTerms = client([{ data: row, error: null }])
    expect((await loadBrandKitSummary(withTerms as never, OTHER, { withContractTerms: true })).hasContractTerms).toBe(true)
    expect(withTerms.selects[0]).toContain('kit_contract_terms:brand_kit->contractTerms')
    expect(withTerms.selects[0]).not.toContain('proposalCopy')
  })

  it.each([
    ['all three valid', TERMS],
    ['repair missing', { installation: TERMS.installation, contingency: ['c'] }],
    ['installation section with no content', { ...TERMS, installation: [{ title: 'S1', content: [] }] }],
    ['an entry too long', { ...TERMS, contingency: ['x'.repeat(4001)] }],
    ['an empty object', {}],
    ['none', undefined],
  ])('half-filled kits: the light and full readers agree (%s)', async (_label, contractTerms) => {
    const kit = { version: 1, contractTerms }
    const full = await loadBrandKit(client([{ data: { brand_kit: kit, original_brand: true }, error: null }]) as never, ARX)
    const light = await loadBrandKitSummary(client([{ data: { kit_version: 1, kit_contract_terms: contractTerms, original_brand: true }, error: null }]) as never, ARX, { withContractTerms: true })
    expect(light.hasContractTerms).toBe(full.kit.contractTerms !== null)
    expect(light.legacy).toBe(full.legacy)
  })

  it('no version = not stored (original company → fallback); others nothing; unreadable = ok false; foreign logo = none', async () => {
    const arx = await loadBrandKitSummary(client([{ data: { kit_version: null, original_brand: true }, error: null }]) as never, ARX, { withContractTerms: true })
    expect(arx).toMatchObject({ ok: true, legacy: true, hasContractTerms: true, documentLogo: { bundledFile: '/brand/arx-shield.png' } })
    expect(await loadBrandKitSummary(client([{ data: { kit_version: null, original_brand: false }, error: null }]) as never, OTHER, { withContractTerms: true })).toMatchObject({ ok: true, hasContractTerms: false, documentLogo: null })
    const down = { data: null, error: { code: '500', message: 'down' } }
    expect((await loadBrandKitSummary(client([down, down]) as never, OTHER)).ok).toBe(false)
    const foreign = await loadBrandKitSummary(client([{ data: { kit_version: 1, kit_document_logo: `org/${ARX}/logo-document.png`, original_brand: false }, error: null }]) as never, OTHER)
    expect(foreign.documentLogo).toBeNull()
  })
})

describe('kit logos', () => {
  const org = { logo_url: `org/${OTHER}/logo.png?v=1`, settings: { logo_dark_url: `org/${OTHER}/logo-dark.png?v=2` } }

  it('href: the kit object through the logo route, a bundled file as is, else the uploaded logo', () => {
    expect(kitLogoHref(OTHER, org, { storagePath: `org/${OTHER}/logo-document.png` }, 'document')).toMatch(new RegExp(`^/api/org-logo/${OTHER}\\?variant=document&v=`))
    expect(kitLogoHref(ARX, null, { bundledFile: '/brand/arx-shield.png' }, 'document')).toBe('/brand/arx-shield.png')
    expect(kitLogoHref(OTHER, org, null, 'document')).toMatch(new RegExp(`^/api/org-logo/${OTHER}\\?v=`))
    // the report cover is dark: its own logo-dark only, never the main logo (none = the company-name text)
    expect(kitLogoHref(OTHER, org, null, 'report')).toMatch(new RegExp(`^/api/org-logo/${OTHER}\\?variant=dark&v=`))
    expect(kitLogoHref(OTHER, { logo_url: `org/${OTHER}/logo.png?v=1`, settings: {} }, null, 'report')).toBeNull()
    expect(kitLogoHref(OTHER, null, null, 'document')).toBeNull()
  })

  it('bytes: the bundled fallback reads the same file, as the base64 PNG the certificate always embedded', async () => {
    const img = await loadDocumentLogoImage({} as never, ARX, { bundledFile: '/brand/arx-shield.png' })
    expect(img).toEqual({ ok: true, logo: { data: `data:image/png;base64,${readFileSync(path.join(ROOT, 'public/brand/arx-shield.png')).toString('base64')}`, format: 'PNG' } })
  })

  it('bytes: a kit object is signed and downloaded; a failure REFUSES (never a stored document without it)', async () => {
    const png = readFileSync(path.join(ROOT, 'public/brand/arx-shield.png'))
    const signed: string[] = []
    const admin = { storage: { from: () => ({ createSignedUrl: async (p: string) => { signed.push(p); return { data: { signedUrl: `https://x/${p}` }, error: null } } }) } }
    const orig = global.fetch
    global.fetch = jest.fn(async () => new Response(png)) as never
    try {
      const img = await loadDocumentLogoImage(admin as never, ARX, { storagePath: `org/${ARX}/logo-document.png` })
      expect(signed).toEqual([`org/${ARX}/logo-document.png`])
      expect(img).toEqual({ ok: true, logo: { data: `data:image/png;base64,${png.toString('base64')}`, format: 'PNG' } })
      jest.spyOn(console, 'error').mockImplementation(() => {})
      global.fetch = jest.fn(async () => new Response('nope', { status: 404 })) as never
      expect(await loadDocumentLogoImage(admin as never, ARX, { storagePath: `org/${ARX}/logo-document.png` })).toMatchObject({ ok: false })
      global.fetch = jest.fn(() => Promise.reject(new DOMException('aborted', 'TimeoutError'))) as never
      expect(await loadDocumentLogoImage(admin as never, ARX, { storagePath: `org/${ARX}/logo-document.png` })).toMatchObject({ ok: false })
      // no kit logo: the uploaded logo failing is just no logo (a company with none prints none)
      const noOrg = { ...admin, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) }
      expect(await loadDocumentLogoImage(noOrg as never, OTHER, null, 'document')).toEqual({ ok: true, logo: null })
    } finally {
      global.fetch = orig
    }
  })
})
