import Link from 'next/link'

import { agreementLabel, type AgreementStatus } from '@/lib/development-agreements'

/**
 * One development's agreement status ("Agreement signed Nov 30" / "Sent, waiting" / "Agreement needed") and, when the person may send
 * it and it is not signed or waiting, the "Send development agreement" button (the existing send-for-signature screen, prefilled).
 */
export default function AgreementBit({ status, sendHref }: { status: AgreementStatus; sendHref: string | null }) {
  const tone = status.state === 'signed' ? 'border-emerald-700 bg-emerald-50' : status.state === 'sent' ? 'border-indigo-700 bg-indigo-50' : 'border-amber-600 bg-amber-50'
  return (
    <span className="flex flex-wrap items-center gap-2" data-testid="agreement-bit">
      <span className={`inline-flex min-h-tap items-center rounded-ui border px-2 text-ui-sm font-semibold text-ink ${tone}`} data-testid="agreement-status">
        {agreementLabel(status)}
      </span>
      {status.state === 'needed' && sendHref ? (
        <Link href={sendHref} className="inline-flex min-h-tap items-center rounded-ui border border-surface-line bg-surface px-3 text-ui-sm font-semibold text-brand-800 underline" data-testid="send-agreement">
          Send development agreement
        </Link>
      ) : null}
    </span>
  )
}
