import type { LotHead } from '@/lib/properties'

/** Long names on the board stop at two lines with an ellipsis (the full words go in a `title`). Never add `block`: it undoes the clamp. */
export const CLAMP = 'line-clamp-2 min-w-0 [overflow-wrap:anywhere]'

/** The development and the builder on their own lines, each wrapping in full. */
export function LotUnder({ under, className = '' }: { under: string; className?: string }) {
  return (
    <>
      {under.split(' · ').map((part, i) => (
        <span key={i} data-lot-under className={`mt-1 block min-w-0 text-ui-sm leading-5 text-ink [overflow-wrap:break-word] ${className}`}>{part}</span>
      ))}
    </>
  )
}

/** A builder's lot on any card: "Lot 204" first and strongest (never cut off), the development and builder smaller under it. */
export function LotLines({ lot, leadClass = '', underClass = CLAMP, stacked = false }: { lot: LotHead; leadClass?: string; underClass?: string; /** Development and builder on separate lines, never cut (underClass then adds to them). */ stacked?: boolean }) {
  return (
    <>
      <span data-lot className={`block min-w-0 text-ui-base font-semibold leading-5 text-ink [overflow-wrap:break-word] ${leadClass}`}>{lot.lead}</span>
      {!lot.under ? null : stacked ? <LotUnder under={lot.under} className={underClass === CLAMP ? '' : underClass} /> : <span className={`${underClass} text-ui-sm leading-5 text-ink`}>{lot.under}</span>}
    </>
  )
}
