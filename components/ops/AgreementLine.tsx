import Link from 'next/link'

import { agreementLabel, type AgreementStatus } from '@/lib/development-agreements'

const DOT: Record<AgreementStatus['state'], string> = { signed: 'bg-emerald-700', sent: 'bg-brand-800', needed: 'bg-amber-600' }

/**
 * THE one drawing of a development's agreement status (the Customer File's development row, the board's list card and the board's
 * detail): a coloured dot + "Agreement signed Dec 4" / "Sent, waiting" / "No signed agreement", and, only when there is no signed agreement
 * and `sendHref` is given, a "Send" link (the existing send-for-signature screen, prefilled). Callers pass `sendHref` only for a person
 * `maySendForms` allows, and never inside another link (the board's list card passes none: the card opens the detail, which has it).
 */
export default function AgreementLine({ status, sendHref = null, development, className = '' }: { status: AgreementStatus; sendHref?: string | null; /** The development's name: the Send link's accessible name says which one. */ development?: string; className?: string }) {
  return (
    <span className={`flex flex-wrap items-center gap-x-2 ${className}`} data-testid="agreement-line">
      <span className="inline-flex min-h-[1.75rem] items-center gap-2 text-ui-sm font-semibold text-ink" data-testid="agreement-status">
        <span aria-hidden className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${DOT[status.state]}`} />
        {agreementLabel(status)}
      </span>
      {status.state === 'needed' && sendHref ? (
        <>
          <span aria-hidden className="text-ui-sm text-ink">·</span>
          <Link href={sendHref} aria-label={development ? `Send ${development} agreement` : 'Send agreement'} className="inline-flex min-h-tap min-w-tap items-center justify-center text-ui-sm font-semibold text-brand-800 underline" data-testid="send-agreement">
            Send
          </Link>
        </>
      ) : null}
    </span>
  )
}
