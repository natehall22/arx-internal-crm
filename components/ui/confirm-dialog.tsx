'use client'

import * as React from 'react'
import * as AlertDialog from '@radix-ui/react-alert-dialog'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/cn'

export type ConfirmOptions = {
  title: string
  description?: string
  confirmLabel?: string
  cancelLabel?: string
  /** Red confirm button for destructive actions. */
  destructive?: boolean
  /** The safe answer is the likely one: Cancel is the main (gold) button and confirm the plain one. Escape and Enter still mean Cancel. */
  cancelIsMain?: boolean
  /** Optional picture / summary shown above the title (e.g. the prize being requested). */
  media?: React.ReactNode
  /** Full-width confirm with Cancel as a plain text button under it (shorter sheet on small phones). */
  stacked?: boolean
  /** One bold line above the description (the number that matters, e.g. "440 → 40 to spend after this"). */
  emphasis?: string
  /** With `stacked`: the confirm button's own classes (a screen that draws its primary in the company's main color). */
  confirmClassName?: string
}

/** A long label (a supplier's full name) takes more lines; it never leaves the dialog. */
const FITS = 'max-w-full whitespace-normal break-words'

type Pending = ConfirmOptions & { resolve: (ok: boolean) => void }
let open: ((p: Pending) => void) | null = null

/**
 * Promise-based replacement for window.confirm():  `if (!(await confirmDialog({ title: 'Delete this?' }))) return`
 * Needs <ConfirmHost /> mounted once (root layout). Resolves false if the host isn't mounted, so a missing host
 * can never silently approve a destructive action.
 */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    if (!open) return resolve(false)
    // A second call while one is showing replaces it: settle the first as "no" so its caller never hangs.
    open({ ...options, resolve })
  })
}

/**
 * A form dialog's way out (Escape, Close, a tap on the dimmed page): never while saving, and it asks before typed text is thrown away.
 * Put `onChange={touch}` on the box around the fields and send every dismiss to `leave`.
 */
export function useLeaveForm(isOpen: boolean, saving: boolean, close: () => void) {
  const typed = React.useRef(false)
  React.useEffect(() => { if (!isOpen) typed.current = false }, [isOpen])
  return {
    touch: () => { typed.current = true },
    leave: async () => {
      if (saving) return
      if (typed.current && !(await confirmDialog({ title: 'Leave without saving?', description: 'What you typed has not been saved.', confirmLabel: 'Leave', cancelLabel: 'Keep editing', destructive: true }))) return
      close()
    },
  }
}

export function ConfirmHost() {
  const [pending, setPending] = React.useState<Pending | null>(null)
  React.useEffect(() => {
    open = (p) => setPending((prev) => {
      prev?.resolve(false)
      return p
    })
    return () => {
      open = null
    }
  }, [])
  const [head, ...tail] = (pending?.title ?? '').split('\n')
  const body = [...(tail.length ? [tail.join('\n').trim()] : []), pending?.description ?? ''].filter(Boolean).join('\n')
  const cancelRef = React.useRef<HTMLButtonElement>(null)
  const finish = (ok: boolean) => {
    pending?.resolve(ok)
    setPending(null)
  }
  const cancel = <Button key="cancel" ref={cancelRef} className={FITS} variant={pending?.cancelIsMain ? 'primary' : 'secondary'} onClick={() => finish(false)}>{pending?.cancelLabel ?? 'Cancel'}</Button>
  const confirm = <Button key="confirm" className={FITS} variant={pending?.destructive ? 'danger' : pending?.cancelIsMain ? 'secondary' : 'primary'} onClick={() => finish(true)}>{pending?.confirmLabel ?? 'Confirm'}</Button>
  return (
    <AlertDialog.Root open={!!pending} onOpenChange={(o) => !o && finish(false)}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-[60] bg-black/50" />
        <AlertDialog.Content
          // Focus starts on Cancel in both layouts, so Enter or a stray key press never confirms (the stacked confirm comes first in the DOM).
          onOpenAutoFocus={(e) => { e.preventDefault(); cancelRef.current?.focus() }}
          className="fixed inset-x-0 bottom-0 z-[60] flex flex-col gap-3 rounded-t-2xl bg-surface p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] text-ink shadow-xl sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-ui sm:pb-5">
          {pending?.media}
          <AlertDialog.Title className="break-words text-ui-lg font-semibold">{head}</AlertDialog.Title>
          {pending?.emphasis && <p className="text-ui-lg font-bold tabular-nums">{pending.emphasis}</p>}
          <AlertDialog.Description className="whitespace-pre-line break-words text-ui-base text-ink">{body}</AlertDialog.Description>
          {pending?.stacked ? (
            <div className="mt-1 flex flex-col gap-1">
              <Button size="lg" className={cn(FITS, 'w-full', pending.confirmClassName)} variant={pending.destructive ? 'danger' : pending.confirmClassName ? 'ghost' : 'primary'} onClick={() => finish(true)}>{pending.confirmLabel ?? 'Confirm'}</Button>
              <Button ref={cancelRef} variant="ghost" className={cn(FITS, 'w-full underline')} onClick={() => finish(false)}>{pending.cancelLabel ?? 'Cancel'}</Button>
            </div>
          ) : (
            // The main button is last: on the right, or on top when the two do not fit side by side.
            <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap-reverse sm:justify-end">
              {pending?.cancelIsMain ? [confirm, cancel] : [cancel, confirm]}
            </div>
          )}
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}
