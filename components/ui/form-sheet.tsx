'use client'

import { useRef, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'

/** After the sheet turns into a question, taps are ignored this long: the second half of a slow double tap is not an answer. */
const UNREAD_MS = 600

/** One sheet with one Save. A double tap saves once; an error stays on the sheet with what was typed. */
export function Sheet({ title, save, saveLabel = 'Save', busyLabel, destructive = false, holdWhileBusy = false, saveDisabled = false, onClose, extra, children }: {
  title: string
  /** null = saved, the sheet closes; text = why not; '' = stay open, the sheet now asks something (taps wait `UNREAD_MS`). */
  save: () => Promise<string | null>
  saveLabel?: string
  /** What the button says while it saves (e.g. "Voiding…"). */
  busyLabel?: string
  /** Red save button. */
  destructive?: boolean
  /** The sheet can't be closed while it saves: for a save whose answer may be a question. */
  holdWhileBusy?: boolean
  /** Nothing can be saved yet; the sheet says why. */
  saveDisabled?: boolean
  onClose: () => void
  extra?: ReactNode
  children: ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const going = useRef(false)
  const readyAt = useRef(0)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (saveDisabled || going.current || Date.now() < readyAt.current) return
    going.current = true
    setBusy(true)
    setError(null)
    const problem = await save()
    if (problem === '') readyAt.current = Date.now() + UNREAD_MS
    going.current = false
    setBusy(false)
    if (problem === null) onClose()
    else setError(problem)
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !(holdWhileBusy && going.current)) onClose() }}>
      <DialogContent title={title} showClose>
        <form noValidate onSubmit={submit} className="flex flex-col gap-3">
          {children}
          {error ? <p role="alert" className="text-ui-base font-semibold text-danger">{error}</p> : null}
          <DialogFooter>
            {extra}
            <Button type="submit" variant={destructive ? 'danger' : 'primary'} loading={busy} disabled={saveDisabled}>{busy && busyLabel ? busyLabel : saveLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
