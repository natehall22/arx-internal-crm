'use client'

import Link from 'next/link'

import { useSendForm } from '@/components/signing/SendFormButton'
import { Button } from '@/components/ui'
import type { AgreementFormState, AgreementFormView } from '@/lib/signing/agreement-form'

const DOT: Record<AgreementFormState, string> = { signed: 'bg-emerald-700', sent: 'bg-brand-800', not_sent: 'bg-amber-600', declined: 'bg-rose-700', expired: 'bg-amber-600', unknown: 'bg-amber-600' }
const link = 'inline-flex min-h-tap items-center text-ui-base font-semibold text-brand-800 underline'

/**
 * THE one drawing of the separate agreement on an approved quote (quote page, customer file, job): its state in words and one next step.
 * Sending is the existing send screen, filled in (`useSendForm`). What each person sees is decided in lib/signing/agreement-form-db.ts.
 */
export default function AgreementFormLine({ view, showQuote = false }: { view: AgreementFormView; /** More than one approved quote on the screen: say which. */ showQuote?: boolean }) {
  const form = useSendForm(view.send ?? {})
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-ui border border-surface-line p-3" data-testid="agreement-form">
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-ui-base text-ink">
        <span aria-hidden className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${DOT[view.state]}`} />
        <span className="min-w-0 break-words font-semibold">{view.name}{showQuote && view.quoteNumber ? ` (${view.quoteNumber})` : ''}:</span>
        <span>{view.label}</span>
      </p>
      {view.send ? (
        <Button variant="primary" className="min-h-tap" loading={form.busy} onClick={() => void form.start()}>{view.state === 'declined' ? `Send ${view.name} again` : `Send ${view.name}`}</Button>
      ) : view.uploadHref ? (
        <Link href={view.uploadHref} className={link}>Upload your {view.name}</Link>
      ) : null}
      {view.openHref ? <Link href={view.openHref} className={link}>{view.state === 'signed' ? 'See signed copy' : view.state === 'expired' ? 'Extend and resend' : 'Open'}</Link> : null}
      {form.dialog}
    </div>
  )
}
