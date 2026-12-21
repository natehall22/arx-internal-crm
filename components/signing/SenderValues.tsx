'use client'

import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/field'
import { senderBlanks, type PlacedField } from '@/lib/signing/requests/types'

/** True when every blank the sender types has a value (automatic ones are computed on the server). */
export function senderValuesComplete(fields: readonly PlacedField[], values: Record<string, string>): boolean {
  return senderBlanks(fields).every((b) => b.auto || (values[b.label] ?? '').trim().length > 0)
}

/**
 * "Fill in before sending": the saved form's sender blanks (prices, amounts, dates…), typed once, stamped into the PDF on the server
 * (lib/signing/requests/prefill.ts) and read-only to signers. Used by every send of a saved form (single and bulk).
 */
export function SenderValues({ fields, values, onChange }: { fields: readonly PlacedField[]; values: Record<string, string>; onChange: (v: Record<string, string>) => void }) {
  const blanks = senderBlanks(fields)
  if (blanks.length === 0) return null
  return (
    <section aria-labelledby="sv" className="space-y-2 text-ink">
      <h2 id="sv" className="text-lg font-semibold">Fill in before sending</h2>
      <p className="text-base">These print on the form. The signer sees them but cannot change them.</p>
      {blanks.map((b, i) =>
        b.auto ? (
          <Card key={b.label} className="p-3 text-base"><span className="font-semibold">{b.label}</span>: filled in automatically when sent</Card>
        ) : (
          <div key={b.label}>
            <label htmlFor={`sv-${i}`} className="mb-1 block text-base font-semibold">{b.label}</label>
            <Input id={`sv-${i}`} className="text-base" maxLength={120} value={values[b.label] ?? ''} onChange={(e) => onChange({ ...values, [b.label]: e.target.value })} />
          </div>
        ),
      )}
    </section>
  )
}
