/** @jest-environment node */
/**
 * Review M1: anything that STORES or SENDS a document refuses when the company's brand kit cannot be read, or when the kit sets a
 * logo that will not load — never a stored document without the company's own words or artwork. Only screens may degrade.
 */
import { readFileSync } from 'fs'
import path from 'path'

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { generateCompletionCertificateDocument } from '@/lib/completion-certificate'
import { BrandKitUnavailableError } from '@/lib/org-brand-kit'

const ORG = '11111111-2222-4333-8444-555555555555'
const ROOT = path.resolve(__dirname, '..', '..')

function setup(orgs: Record<string, unknown>[]) {
  const db = createFakeDb({
    orgs,
    production_jobs: [{ id: 'j1', org_id: ORG, job_number: 'J-1', status: 'complete', address_text: '1 Main', customer_id: null }],
    documents: [],
  })
  const uploads: string[] = []
  const client = {
    from: (t: string) => (db.client as any).from(t),
    storage: {
      from: () => ({
        upload: async (p: string) => {
          uploads.push(p)
          return { error: null }
        },
        createSignedUrl: async (p: string) => ({ data: { signedUrl: `https://files.test/${p}` }, error: null }),
      }),
    },
  }
  return { db, client, uploads }
}

describe('completion certificate (stored and sent)', () => {
  let err: jest.SpyInstance
  const origFetch = global.fetch
  beforeEach(() => {
    err = jest.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    err.mockRestore()
    global.fetch = origFetch
  })

  it('an unreadable kit: refused (503 error), nothing stored', async () => {
    const { client, uploads } = setup([]) // the org row cannot be found → kit not ok
    await expect(generateCompletionCertificateDocument(client as never, { orgId: ORG, jobId: 'j1', uploadedBy: 'u1', force: true })).rejects.toBeInstanceOf(BrandKitUnavailableError)
    expect(uploads).toEqual([])
  })

  it('the kit sets a logo that fails to load (timeout / 404): refused, nothing stored', async () => {
    const { client, uploads } = setup([{ id: ORG, name: 'Summit', brand_kit: { version: 1, documentLogo: `org/${ORG}/logo-document.png` } }])
    global.fetch = jest.fn(() => Promise.reject(new DOMException('aborted', 'TimeoutError'))) as never
    const e = await generateCompletionCertificateDocument(client as never, { orgId: ORG, jobId: 'j1', uploadedBy: 'u1', force: true }).catch((x) => x)
    expect(e).toBeInstanceOf(BrandKitUnavailableError)
    expect((e as BrandKitUnavailableError).status).toBe(503)
    expect(uploads).toEqual([])
  })

  it('the kit logo loads: the certificate is stored', async () => {
    const { client, uploads } = setup([{ id: ORG, name: 'Summit', brand_kit: { version: 1, documentLogo: `org/${ORG}/logo-document.png` } }])
    const png = readFileSync(path.join(ROOT, 'public/brand/arx-shield.png'))
    global.fetch = jest.fn(async () => new Response(png)) as never
    await generateCompletionCertificateDocument(client as never, { orgId: ORG, jobId: 'j1', uploadedBy: 'u1', force: true }).catch(() => null)
    expect(uploads).toHaveLength(1)
  })
})

describe('other stored / sent documents refuse on an unreadable kit (source guard: their routes are not unit-testable here)', () => {
  const read = (f: string) => readFileSync(path.join(ROOT, f), 'utf8')
  it('proposal API (its answer becomes the stored proposal snapshot): 503', () => {
    const src = read('app/api/proposals/[id]/route.ts')
    expect(src).toMatch(/if \(companyKit && !companyKit\.ok\) \{\s*return NextResponse\.json\([^)]*\{ status: 503 \}\)/)
  })
  it('certificate routes map the refusal to 503', () => {
    for (const f of ['app/api/ops/jobs/[id]/completion-certificate/route.ts', 'app/api/ops/jobs/[id]/completion-certificate/send/route.ts']) {
      expect(read(f)).toContain('error instanceof BrandKitUnavailableError ? 503 : 500')
    }
  })
  it('contract create, signing and PDF finalize refuse on !ok; the report builder refuses to build (stored PDF)', () => {
    expect(read('app/api/contracts/create/route.ts')).toMatch(/!orgKit\.ok/)
    expect(read('app/api/contracts/sign/route.ts')).toMatch(/if \(!kit\.ok\)/)
    expect(read('lib/contracts/finalize-pdf.ts')).toMatch(/if \(!kitOk\)/)
    expect(read('app/opportunities/[id]/report/page.tsx')).toContain('logoUnavailable={!kitOk}')
    expect(read('components/inspection-report/ReportBuilder.tsx')).toMatch(/if \(props\.logoUnavailable\) throw/)
    expect(read('components/inspection-report/ReportBuilder.tsx')).toMatch(/if \(props\.logoRequired && !logoPng\) throw/)
  })
  it('appointment cards (printed from the screen): an unreadable kit shows a plain message and no printable cards', () => {
    const src = read('app/admin/print-kit/appointment-cards/page.tsx')
    const refusal = src.slice(src.indexOf('if (!kitOk) {'), src.indexOf('const brand = printKitBrand('))
    expect(refusal).toContain("Couldn&apos;t load your company&apos;s card settings. Try again.")
    expect(refusal).not.toContain('AppointmentCardsClient')
    expect(src.indexOf('if (!kitOk) {')).toBeLessThan(src.indexOf('<AppointmentCardsClient'))
  })
})
