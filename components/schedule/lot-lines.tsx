import type { LotHead } from '@/lib/properties'

/** Long names on the board stop at two lines with an ellipsis (the full words go in a `title`). Never add `block`: it undoes the clamp. */
export const CLAMP = 'line-clamp-2 min-w-0 [overflow-wrap:anywhere]'

/** A builder's lot on any card: "Lot 204" first and strongest (never cut off), the development and builder smaller under it. */
export function LotLines({ lot, leadClass = '', underClass = CLAMP }: { lot: LotHead; leadClass?: string; underClass?: string }) {
  return (
    <>
      <span data-lot className={`block min-w-0 text-ui-base font-semibold leading-5 text-ink [overflow-wrap:break-word] ${leadClass}`}>{lot.lead}</span>
      {lot.under ? <span className={`${underClass} text-ui-sm leading-5 text-ink`}>{lot.under}</span> : null}
    </>
  )
}
