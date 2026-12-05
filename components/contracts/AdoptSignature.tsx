'use client'

import { useEffect, useState } from 'react'

import SignaturePad from '@/components/contracts/SignaturePad'
import { renderTypedSignature, signatureFont } from '@/components/contracts/signature-font'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { TYPED_SIZE, type MarkKind, type SignatureMethod } from '@/lib/typed-signature'

export const SIGNATURE_STYLE_FAILED = 'Couldn\u2019t load the signature style \u2014 tap Draw instead.'

/** What a person adopted. `image` is the PNG every contract / change order stores (null only when the caller asked for text only). */
export type AdoptedMark = { method: SignatureMethod; text: string | null; image: string | null }

// Neutral black, not the brand color: these sheets sit on customer pages that carry the company's own look (as SignerFlow).
const tabCls = (on: boolean) => `min-h-[48px] flex-1 rounded-ui border-2 text-base font-semibold ${on ? 'border-black bg-gray-900 text-white' : 'border-gray-400 bg-white text-[#2c2c2a]'}` // ui-ok: neutral selected tab on customer signing pages
const inputCls = 'w-full min-h-[48px] rounded-ui border-2 border-gray-400 bg-white px-3 text-base text-black'
const primaryCls = 'min-h-[52px] w-full rounded-ui bg-gray-900 px-4 text-lg font-semibold text-white disabled:bg-gray-100 disabled:text-gray-600 disabled:ring-1 disabled:ring-inset disabled:ring-gray-300' // ui-ok: neutral primary on customer signing pages (same as SignerFlow)

/**
 * THE "Adopt your signature" sheet (bottom sheet on a phone): used by the rep (agreement step 3), the customer's agreement page
 * (signature and initials) and the /sign form signer. The name is already typed, "Type" is the default tab (the name in the
 * bundled script face), one tap adopts it; "Draw" stays one tab away (the one pad, SignaturePad).
 *
 * typedAs 'png'  -> a typed mark is rendered to a PNG here (contracts: stored exactly like a drawn one)
 * typedAs 'text' -> a typed mark comes back as text only (contract initials boxes; /sign stamps typed text itself)
 */
export function AdoptSignatureSheet({
  open, onClose, onAdopt, kind, defaultText, typedAs = 'png', allowDraw = true, title,
}: {
  open: boolean
  onClose: () => void
  onAdopt: (mark: AdoptedMark) => void
  kind: MarkKind
  defaultText: string
  typedAs?: 'png' | 'text'
  allowDraw?: boolean
  title?: string
}) {
  const initials = kind === 'initials'
  const [tab, setTab] = useState<'type' | 'draw'>('type')
  const [text, setText] = useState(defaultText)
  const [drawn, setDrawn] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Every opening starts from the current name (it may have been corrected since the last time).
  useEffect(() => {
    if (!open) return
    setTab('type')
    setText(defaultText)
    setDrawn(null)
    setError(null)
  }, [open, defaultText])

  const typed = text.trim().slice(0, TYPED_SIZE[kind].maxText)
  const ready = tab === 'type' ? typed.length > 0 : !!drawn

  async function adopt() {
    if (!ready || busy) return
    if (tab === 'draw') return onAdopt({ method: 'drawn', text: null, image: drawn })
    if (typedAs === 'text') return onAdopt({ method: 'typed', text: typed, image: null })
    setBusy(true)
    setError(null)
    try {
      const image = await renderTypedSignature(typed, kind)
      if (!image) throw new Error('render')
      onAdopt({ method: 'typed', text: typed, image })
    } catch {
      setError(SIGNATURE_STYLE_FAILED)
    } finally {
      setBusy(false)
    }
  }

  const heading = title ?? (initials ? 'Adopt your initials' : 'Adopt your signature')
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent title={heading} className="text-[#2c2c2a]" data-testid="adopt-signature-sheet">
        {allowDraw && (
          <div className="flex gap-2" role="tablist">
            {(['type', 'draw'] as const).map((t) => (
              <button key={t} role="tab" aria-selected={tab === t} type="button" onClick={() => setTab(t)} className={tabCls(tab === t)}>
                {t === 'type' ? 'Type' : 'Draw'}
              </button>
            ))}
          </div>
        )}
        {tab === 'type' ? (
          <div>
            <label htmlFor="adopt-mark-text" className="block text-base font-semibold">{initials ? 'Your initials' : 'Your full name'}</label>
            <input
              id="adopt-mark-text"
              className={inputCls}
              value={text}
              autoComplete={initials ? 'off' : 'name'}
              maxLength={TYPED_SIZE[kind].maxText}
              onChange={(e) => setText(initials ? e.target.value.toUpperCase() : e.target.value)}
            />
            <div
              data-testid="adopt-signature-preview"
              className={`${signatureFont.className} mt-3 flex min-h-[88px] items-center justify-center overflow-hidden rounded-ui border-2 border-gray-300 bg-white px-3 text-black`}
              style={{ fontSize: initials ? 40 : 'clamp(28px, 9vw, 44px)' }}
            >
              <span className="truncate">{typed || ' '}</span>
            </div>
          </div>
        ) : (
          <SignaturePad onChange={setDrawn} value={drawn} width={initials ? 220 : 400} height={initials ? 110 : 150} />
        )}
        <p className="text-base">I understand this counts as my legal {initials ? 'initials' : 'signature'}.</p>
        {error && <p role="alert" className="text-base font-medium text-red-800">{error}</p>}
        <button type="button" className={primaryCls} disabled={!ready || busy} onClick={() => void adopt()}>
          {busy ? 'Preparing…' : initials ? 'Adopt initials' : 'Adopt and sign'}
        </button>
        <button type="button" className="min-h-[44px] text-base font-medium underline" onClick={onClose}>Cancel</button>
      </DialogContent>
    </Dialog>
  )
}

/**
 * A signature line on a form: the adopted signature (with "Change"), or one big "Tap to sign" button that opens the sheet.
 * Hands out the PNG, how it was made and (typed) the name it shows.
 */
export function SignatureField({
  value, defaultName, onChange, label = 'Signature', disabled = false,
}: {
  value: string | null
  defaultName: string
  /** `text` is the typed name for a typed signature (the caller writes it back as the printed name, so the two always match). */
  onChange: (mark: { image: string; method: SignatureMethod; text: string | null } | null) => void
  label?: string
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  return (
    <div data-testid="signature-field">
      {value ? (
        <div className="flex items-center gap-3 rounded-ui border-2 border-gray-300 bg-white p-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={value} alt={label} className="h-16 min-w-0 flex-1 object-contain" />
          {!disabled && (
            <button type="button" className="min-h-[44px] shrink-0 rounded-ui border-2 border-gray-500 bg-white px-4 text-base font-semibold text-[#2c2c2a]" onClick={() => setOpen(true)}>
              Change
            </button>
          )}
        </div>
      ) : (
        <button
          type="button"
          disabled={disabled}
          className="flex min-h-[64px] w-full items-center justify-center rounded-ui border-2 border-dashed border-gray-500 bg-white px-4 text-lg font-semibold text-[#2c2c2a] disabled:bg-gray-100 disabled:text-gray-600"
          onClick={() => setOpen(true)}
        >
          Tap to sign
        </button>
      )}
      <AdoptSignatureSheet
        open={open}
        onClose={() => setOpen(false)}
        kind="signature"
        defaultText={defaultName}
        onAdopt={(m) => { setOpen(false); if (m.image) onChange({ image: m.image, method: m.method, text: m.text }) }}
      />
    </div>
  )
}
