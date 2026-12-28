/**
 * The mark at the start of a stored consent (`customer_payment_methods.consent_text`) that limits a card to one door sale:
 * `[door-sale:<signed quote id>:<cents agreed>:<tax|notax>] I authorize …`. Pure. Written by our server only, never from typed text; it
 * comes first so shortening a long consent cannot cut it off. The words after it may change; this shape may not.
 */
export type DoorCardScope = { saleId: string; cents: number; taxed: boolean }

const MARK = /^\[door-sale:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}):(\d{1,9}):(tax|notax)\] /

/** How the mark of one sale begins (ids are hex and dashes: nothing a LIKE pattern reads as a wildcard). */
export const doorCardMarkStart = (saleId: string) => `[door-sale:${saleId}:`

export function withDoorCardMark(s: { id: string; cents: number; taxed: boolean }, words: string): string {
  return `${doorCardMarkStart(s.id)}${s.cents}:${s.taxed ? 'tax' : 'notax'}] ${words}`
}

/** What a stored card is limited to, or null (an ordinary card). */
export function doorCardScope(consentText: string | null | undefined): DoorCardScope | null {
  const m = MARK.exec(consentText ?? '')
  return m ? { saleId: m[1], cents: Number(m[2]), taxed: m[3] === 'tax' } : null
}
