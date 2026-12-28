'use client'

import { useCallback, useEffect, useState } from 'react'
import { useParams } from 'next/navigation'

import ThreadPanel, { type ThreadSurface } from '@/components/customer-file/ThreadPanel'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { useQuickAction } from '@/lib/customer-file/quick-events'

/**
 * The phone's Notes: a button in the bottom bar that opens the whole timeline + composer as a full-height sheet (the desktop has
 * the pinned rail instead, so this is hidden from lg up). "Add note" in the quick-action box opens the same sheet on a phone and
 * jumps to the composer on desktop.
 */
export default function NotesSheetButton({ customerId, dealId, canSeeMoney, surface }: { customerId: string; dealId: string; canSeeMoney: boolean; surface: ThreadSurface }) {
  const [open, setOpen] = useState(false)
  // A link to one message (/…/n/<id>) or to the notes tab (/…/notes): on a phone the thread lives only in this sheet, so open it
  // once on arrival (the thread scrolls to and flashes the message). From lg up the pinned rail already shows it.
  const params = useParams() as { tab?: string; messageId?: string } | null
  const wantsNotes = !!params?.messageId || params?.tab === 'notes'
  useEffect(() => {
    if (wantsNotes && !window.matchMedia('(min-width: 1024px)').matches) setOpen(true)
  }, [wantsNotes])
  const onNote = useCallback(() => {
    if (window.matchMedia('(min-width: 1024px)').matches) {
      const box = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')
      // An empty card is one line: its button opens the composer and puts the cursor in it.
      if (!box) return document.querySelector<HTMLButtonElement>('[data-add-note]')?.click()
      box.focus()
      box.scrollIntoView({ block: 'center' })
    } else setOpen(true)
  }, [])
  useQuickAction('open_notes', onNote)
  return (
    <>
      <Button variant="secondary" className="lg:hidden" onClick={() => setOpen(true)}>Notes</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title="Notes" showClose className="h-[100dvh] max-h-[100dvh] gap-2 overflow-hidden rounded-none p-3 sm:h-[100dvh] sm:max-w-none sm:rounded-none">
          {open ? <ThreadPanel customerId={customerId} dealId={dealId} variant="sheet" canSeeMoney={canSeeMoney} surface={surface} /> : null}
        </DialogContent>
      </Dialog>
    </>
  )
}
