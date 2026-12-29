'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

import RemindButton from '@/components/reminders/RemindButton'
import { Button } from '@/components/ui/button'
import { useHeaderSlot } from '@/lib/customer-file/job-header'
import { logFileEvent } from '@/lib/customer-file/events'
import { fireQuickAction } from '@/lib/customer-file/quick-events'

/**
 * ONE box of the things people do all day: log a call, add a note, remind, send a form. Each is an existing
 * action (the same dialogs and writers the header and the Sales section use); this box only starts them. The server decides
 * which ones this person may do (`canSendForm` is false when not).
 */
export default function QuickActionBox({ remindTarget, canSendForm, canNote }: { remindTarget: { jobId?: string; customerId: string }; canSendForm: boolean; canNote: boolean }) {
  // A computer: in the file header's own row. Narrower: a plain row under the job's tabs. Never a card of its own.
  const [wide, setWide] = useState(false)
  useEffect(() => {
    const q = window.matchMedia?.('(min-width: 1024px)')
    if (!q) return
    const sync = () => setWide(q.matches)
    sync()
    q.addEventListener('change', sync)
    return () => q.removeEventListener('change', sync)
  }, [])
  const slot = useHeaderSlot('quick', wide)
  const buttons = (
    <div role="region" aria-label="Quick actions" data-testid="quick-actions" className="flex flex-wrap gap-2">
      <Button variant="secondary" size={slot ? 'sm' : undefined} onClick={() => fireQuickAction('log_contact')}>Log call</Button>
      {canNote ? <Button variant="secondary" size={slot ? 'sm' : undefined} onClick={() => fireQuickAction('open_notes')}>Add note</Button> : null}
      <span onClickCapture={() => logFileEvent('quick_action', 'remind')} className="contents"><RemindButton target={remindTarget} /></span>
      {canSendForm ? <Button variant="secondary" size={slot ? 'sm' : undefined} onClick={() => fireQuickAction('send_form')}>Send a form</Button> : null}
    </div>
  )
  return slot ? createPortal(buttons, slot) : buttons
}
