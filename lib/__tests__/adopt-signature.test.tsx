/**
 * "Adopt your signature": ONE sheet for the rep, the customer's agreement page and the /sign form signer. The name is already
 * typed, Type is the default tab, one tap adopts; a typed signature becomes a PNG exactly like a drawn one, under the limit.
 */
import React from 'react'
import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { AdoptSignatureSheet, SignatureField, SIGNATURE_STYLE_FAILED } from '@/components/contracts/AdoptSignature'
import { primaryFamily, renderTypedSignature } from '@/components/contracts/signature-font'
import { initialsFromName, TYPED_SIZE, typedSignatureDataUrl } from '@/lib/typed-signature'
import { cleanSignatureImage, MAX_SIGNATURE_CHARS } from '@/lib/signing-input'

// A real 1x1 PNG: what a canvas hands out (jsdom has no canvas of its own).
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
let fonts: string[]
let texts: string[]
let sizes: Array<[number, number]>
let fontLoaded: boolean
let checked: string[]

beforeEach(() => {
  fontLoaded = true
  checked = []
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { load: async () => [], check: (f: string) => { checked.push(f); return fontLoaded } },
  })
  fonts = []
  texts = []
  sizes = []
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    const canvas = this
    const ctx: Record<string, unknown> = {
      fillRect: jest.fn(), setTransform: jest.fn(), drawImage: jest.fn(),
      fillText: (t: string) => { texts.push(t); sizes.push([canvas.width, canvas.height]) },
      // Width grows with the font size, so a long name has to shrink to fit.
      measureText: (t: string) => ({ width: t.length * (parseInt(String(ctx.font), 10) || 10) * 0.5 }),
    }
    let font = ''
    Object.defineProperty(ctx, 'font', { get: () => font, set: (v: string) => { font = v; fonts.push(v) } })
    return ctx as never
  })
  jest.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => PNG)
})
afterEach(() => jest.restoreAllMocks())

describe('typed signature renderer (lib/typed-signature.ts)', () => {
  it('draws the name with the bundled face first and hands out a PNG the server accepts', () => {
    const out = typedSignatureDataUrl('Dana Avery', { fontFamily: "'Signature'" })
    expect(out).toBe(PNG)
    expect(cleanSignatureImage(out)).toBe(PNG)
    expect(texts).toEqual(['Dana Avery'])
    expect(fonts[0]).toMatch(/^\d+px 'Signature', "Brush Script MT"/)
    expect(sizes[0]).toEqual([TYPED_SIZE.signature.width, TYPED_SIZE.signature.height])
  })

  it('shrinks a long name to fit, and refuses an empty one', () => {
    typedSignatureDataUrl('Bartholomew Montgomery-Fitzgerald Wellington III')
    const first = parseInt(fonts[0], 10)
    const last = parseInt(fonts[fonts.length - 1], 10)
    expect(last).toBeLessThan(first)
    expect(typedSignatureDataUrl('   ')).toBeNull()
  })

  it('initials use their own small canvas', () => {
    typedSignatureDataUrl('DA', { kind: 'initials' })
    expect(sizes[0]).toEqual([TYPED_SIZE.initials.width, TYPED_SIZE.initials.height])
  })

  it('even a canvas full of random gray (far worse than any name) stays under the signature limit', () => {
    // A typed signature is dark text on white; bound it by the worst case for that canvas size as a browser PNG (RGBA).
    const { width, height } = TYPED_SIZE.signature
    const raw = Buffer.alloc((width * 4 + 1) * height)
    let seed = 7
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff
        const o = y * (width * 4 + 1) + 1 + x * 4
        raw[o] = raw[o + 1] = raw[o + 2] = seed & 0xff
        raw[o + 3] = 255
      }
    }
    const base64Chars = Math.ceil((zlib.deflateSync(raw).length + 100) / 3) * 4 + 'data:image/png;base64,'.length
    expect(base64Chars).toBeLessThan(MAX_SIGNATURE_CHARS)
  })

  it('initials come from the name', () => {
    expect(initialsFromName('Dana Avery')).toBe('DA')
    expect(initialsFromName("  pat   o'neil-smith ")).toBe('PO')
    expect(initialsFromName('Mary Ann Lee Jones Smith')).toBe('MALJ')
    expect(initialsFromName('')).toBe('')
  })
})

describe('bundled face (components/contracts/signature-font.ts)', () => {
  it('draws only once the real face is loaded, checking the face itself (not a stand-in)', async () => {
    expect(await renderTypedSignature('Pat Customer')).toBe(PNG)
    expect(checked).toEqual(['64px fontFamily'])
    expect(primaryFamily("'__Sig_abc', cursive")).toBe("'__Sig_abc'")
  })
  it('never bakes a fallback face into a signature: a face that did not load gives nothing', async () => {
    fontLoaded = false
    expect(await renderTypedSignature('Pat Customer')).toBeNull()
    expect(texts).toEqual([])
    Object.defineProperty(document, 'fonts', { configurable: true, value: undefined })
    expect(await renderTypedSignature('Pat Customer')).toBeNull()
  })
  it('the sheet then says to tap Draw instead and adopts nothing', async () => {
    fontLoaded = false
    const onAdopt = jest.fn()
    render(<AdoptSignatureSheet open onClose={() => {}} onAdopt={onAdopt} kind="signature" defaultText="Pat Customer" />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Adopt and sign' })) })
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(SIGNATURE_STYLE_FAILED))
    expect(onAdopt).not.toHaveBeenCalled()
  })
})

describe('AdoptSignatureSheet', () => {
  it('opens on Type with the name already there; one tap adopts a typed PNG', async () => {
    const onAdopt = jest.fn()
    render(<AdoptSignatureSheet open onClose={() => {}} onAdopt={onAdopt} kind="signature" defaultText="Pat Customer" />)
    expect(screen.getByRole('dialog', { name: 'Adopt your signature' })).toBeTruthy()
    expect((screen.getByLabelText('Your full name') as HTMLInputElement).value).toBe('Pat Customer')
    expect(screen.getByRole('tab', { name: 'Type' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Draw' })).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Adopt and sign' })) })
    await waitFor(() => expect(onAdopt).toHaveBeenCalledWith({ method: 'typed', text: 'Pat Customer', image: PNG }))
  })

  it('initials are prefilled and come back as text when the page stores text', async () => {
    const onAdopt = jest.fn()
    render(<AdoptSignatureSheet open onClose={() => {}} onAdopt={onAdopt} kind="initials" typedAs="text" allowDraw={false} defaultText={initialsFromName('Dana Avery')} />)
    expect((screen.getByLabelText('Your initials') as HTMLInputElement).value).toBe('DA')
    expect(screen.queryByRole('tab', { name: 'Draw' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Adopt initials' }))
    expect(onAdopt).toHaveBeenCalledWith({ method: 'typed', text: 'DA', image: null })
  })

  it('cannot adopt an empty name; Draw stays available and starts empty', () => {
    const onAdopt = jest.fn()
    render(<AdoptSignatureSheet open onClose={() => {}} onAdopt={onAdopt} kind="signature" defaultText="" />)
    expect((screen.getByRole('button', { name: 'Adopt and sign' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('tab', { name: 'Draw' }))
    expect((screen.getByRole('button', { name: 'Adopt and sign' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('SignatureField', () => {
  it('shows the adopted signature with Change, or Tap to sign', async () => {
    const onChange = jest.fn()
    const { rerender } = render(<SignatureField value={null} defaultName="Nathan Hall" onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Tap to sign' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Adopt and sign' })) })
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ image: PNG, method: 'typed', text: 'Nathan Hall' }))
    rerender(<SignatureField value={PNG} defaultName="Nathan Hall" onChange={onChange} />)
    expect(screen.getByRole('img').getAttribute('src')).toBe(PNG)
    expect(screen.getByRole('button', { name: 'Change' })).toBeTruthy()
  })
})

describe('one of each', () => {
  const root = path.resolve(__dirname, '..', '..')
  const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')
  it('every signing screen uses the one adopt sheet (no second typed renderer, no outside font host)', () => {
    for (const f of ['components/signing/SignerFlow.tsx', 'app/contracts/sign/[token]/CustomerSigningForm.tsx', 'components/contracts/ContractModal.tsx', 'app/change-orders/sign/[token]/CustomerSigningForm.tsx']) {
      const src = read(f)
      expect(src).toMatch(/components\/contracts\/AdoptSignature'|from '\.\/AdoptSignature'/)
      expect(src).not.toMatch(/function MarkSheet|toDataURL/)
    }
    expect(read('components/contracts/signature-font.ts')).not.toMatch(/https?:\/\//)
    expect(fs.existsSync(path.join(root, 'components/contracts/fonts/DancingScript-OFL.txt'))).toBe(true)
  })
})
