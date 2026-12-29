/** @jest-environment node */
jest.mock('jspdf', () => jest.requireActual('jspdf/dist/jspdf.node.min.js'))
import { readFileSync } from 'fs'
import { join } from 'path'
import { execSync } from 'child_process'
import { jsPDF } from 'jspdf'
import * as zlib from 'zlib'

import { emailLogoImg } from '@/lib/customer-email-layout'
import { drawLogo, fitLogo } from '@/lib/pdf/logo-fit'

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc = (b: Buffer) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
function chunk(type: string, data: Buffer) { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]) }
function png(w: number, h: number): Uint8Array {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  const raw = Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3)])))
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]))
}

describe('logo fit', () => {
  const shapes: Array<[string, number, number]> = [['wide 4:1', 400, 100], ['tall 1:3', 100, 300], ['square', 200, 200]]
  it.each(shapes)('%s keeps its ratio and stays inside the box', (_n, w, h) => {
    const f = fitLogo(w, h, 130, 46)
    expect(f.w / f.h).toBeCloseTo(w / h, 5)
    expect(f.w).toBeLessThanOrEqual(130 + 1e-9)
    expect(f.h).toBeLessThanOrEqual(46 + 1e-9)
  })
  it.each(shapes)('drawLogo draws %s at its own ratio, centered in the box', (_n, w, h) => {
    const doc = new jsPDF({ unit: 'pt', format: 'letter' })
    const d = drawLogo(doc, { data: png(w, h), format: 'PNG' }, { x: 10, y: 20, maxW: 116, maxH: 78 })!
    expect(d.w / d.h).toBeCloseTo(w / h, 5)
    expect(d.x + d.w / 2).toBeCloseTo(10 + 116 / 2, 5)
    expect(d.y + d.h / 2).toBeCloseTo(20 + 78 / 2, 5)
  })
  it('a broken image draws nothing', () => {
    expect(drawLogo(new jsPDF(), { data: new Uint8Array([1, 2, 3]), format: 'PNG' }, { x: 0, y: 0, maxW: 10, maxH: 10 })).toBeNull()
  })
})

describe('guard: no jsPDF image is drawn outside the logo helper', () => {
  // Signature drawers place a hand-drawn signature in a fixed signature box, not a company logo.
  const SIGNATURE_ONLY = ['lib/contracts/generatePdf.ts', 'lib/contracts/generateChangeOrderPdf.ts', 'lib/pdf/job-signoff.ts']
  it('addImage appears only in lib/pdf/logo-fit.ts and the signature drawers', () => {
    const root = join(__dirname, '..', '..')
    const hits = execSync('git grep -l "\\.addImage(" -- app lib components ":!lib/__tests__"', { cwd: root }).toString().split('\n').filter(Boolean)
    const stray = hits.filter((f) => f !== 'lib/pdf/logo-fit.ts' && !SIGNATURE_ONLY.includes(f))
    expect(stray).toEqual([])
    for (const f of SIGNATURE_ONLY) expect(readFileSync(join(root, f), 'utf8')).not.toMatch(/addImage\([^)]*logo/i)
  })
  it('the proposal PDF logo box contains (never stretches) and the email logo has its own worked-out width and height', () => {
    const root = join(__dirname, '..', '..')
    expect(readFileSync(join(root, 'components/ProposalPDFv2.tsx'), 'utf8')).toMatch(/coverLogo: \{[\s\S]*?objectFit: 'contain'/)
    expect(emailLogoImg({ url: 'https://x.test/l.png', width: 240, height: 24 }, 'Co', 0)).toMatch(/width="240" height="24" style="[^"]*width:240px;height:24px/)
  })
})
