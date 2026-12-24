'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'

import { Dialog, DialogContent } from '@/components/ui/dialog'
import { formsHelperLine } from '@/lib/signing/forms-copy'
import { sendFormHref, type SendFormCustomer as Customer } from '@/lib/signing/send-form-href'

type Saved = { id: string; name: string; page_count: number }
/**
 * "Send a form" on a customer's file. Saved forms exist → a dialog lists them (tap one to open it prefilled) plus "Upload a
 * new form"; none → straight to the send screen. Returns `start` (call it from any button or menu item), `busy`, and the
 * `dialog` node to render OUTSIDE any menu. The caller decides who may see it (maySendForms).
 */
export function useSendForm(c: Customer & { /** The one saved form this is about: skip the list. */ templateId?: string | null }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [forms, setForms] = useState<Saved[]>([])
  const [saleFlow, setSaleFlow] = useState(true)
  const lock = useRef(false)

  async function start() {
    if (lock.current) return
    if (c.templateId) return router.push(sendFormHref(c, c.templateId))
    lock.current = true
    setBusy(true)
    try {
      const res = await fetch('/api/signing/templates', { cache: 'no-store' }).catch(() => null)
      const d = res && res.ok ? ((await res.json().catch(() => null)) as { templates?: Saved[]; saleFlow?: boolean } | null) : null
      const list = d?.templates ?? []
      if (list.length === 0) return router.push(sendFormHref(c))
      setForms(list)
      setSaleFlow(d?.saleFlow !== false)
      setOpen(true)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  const dialog = open ? (
    <Dialog open onOpenChange={(o) => !o && setOpen(false)}>
      <DialogContent title="Send a form" description={`Pick a saved form. ${formsHelperLine(saleFlow)}`}>
        <ul className="flex flex-col gap-2">
          {forms.map((f) => (
            <li key={f.id}>
              <a href={sendFormHref(c, f.id)} className="flex min-h-[44px] items-center justify-between gap-2 rounded-lg border border-gray-300 bg-white px-3 text-base font-medium text-[#2c2c2a] hover:bg-gray-50">
                <span className="min-w-0 break-words">{f.name}</span>
                <span className="shrink-0 text-sm font-normal">{f.page_count} page{f.page_count > 1 ? 's' : ''}</span>
              </a>
            </li>
          ))}
          <li>
            <a href={sendFormHref(c)} className="flex min-h-[44px] items-center rounded-lg border border-gray-300 bg-white px-3 text-base font-semibold text-[#2c2c2a] hover:bg-gray-50">Upload a new form</a>
          </li>
        </ul>
      </DialogContent>
    </Dialog>
  ) : null

  return { start, busy, dialog }
}

/** A neutral "Send a form" button (Files tab). */
export default function SendFormButton({ customerId, opportunityId, name, email }: Customer) {
  const f = useSendForm({ customerId, opportunityId, name, email })
  return (
    <>
      <button type="button" disabled={f.busy} onClick={() => void f.start()} className="inline-flex h-11 min-w-[44px] items-center justify-center rounded-lg border border-gray-300 bg-white px-3 text-sm font-medium text-[#2c2c2a] hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300">
        {f.busy ? 'Opening…' : 'Send a form'}
      </button>
      {f.dialog}
    </>
  )
}
