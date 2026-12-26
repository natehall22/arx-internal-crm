'use client'

import Link from 'next/link'

import RemindButton from '@/components/reminders/RemindButton'
import { Button } from '@/components/ui/button'
import { logFileEvent } from '@/lib/customer-file/events'
import { fireQuickAction } from '@/lib/customer-file/quick-events'

/**
 * ONE box of the things people do all day: log a call, add a note, send a quote, remind, send a form. Each is an existing
 * action (the same dialogs and writers the header and the Sales section use); this box only starts them. The server decides
 * which ones this person may do (`quoteHref` / `canSendForm` are null / false when not).
 */
export default function QuickActionBox({ remindTarget, quoteHref, quoteLabel, canSendForm, canNote }: { remindTarget: { jobId?: string; customerId: string }; quoteHref: string | null; quoteLabel: string; canSendForm: boolean; canNote: boolean }) {
  return (
    <section aria-label="Quick actions" data-testid="quick-actions" className="rounded-card border border-surface-line bg-surface p-3 shadow-card">
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => fireQuickAction('log_contact')}>Log call</Button>
        {canNote ? <Button variant="secondary" onClick={() => fireQuickAction('open_notes')}>Add note</Button> : null}
        {quoteHref ? (
          <Button asChild variant="secondary"><Link href={quoteHref} onClick={() => logFileEvent('quick_action', 'send_quote')}>{quoteLabel}</Link></Button>
        ) : null}
        <span onClickCapture={() => logFileEvent('quick_action', 'remind')} className="contents"><RemindButton target={remindTarget} /></span>
        {canSendForm ? <Button variant="secondary" onClick={() => fireQuickAction('send_form')}>Send a form</Button> : null}
      </div>
    </section>
  )
}
