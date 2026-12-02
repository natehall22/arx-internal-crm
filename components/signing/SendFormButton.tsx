'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'

import { Dialog, DialogContent } from '@/components/ui/dialog'

type Saved = { id: string; name: string; page_count: number }

/** The /signing/new link for a customer's deal, with the signer prefilled (and a saved form picked when given). */
export function sendFormHref(c: { customerId: string; opportunityId: string; name?: string | null; email?: string | null }, templateId?: string): string {
  return `/signing/new?${new URLSearchParams({
    ...(templateId ? { template: templateId } : {}),
    customerId: c.customerId,
    opportunityId: c.opportunityId,
    ...(c.name ? { name: c.name } : {}),
    ...(c.email ? { email: c.email } : {}),
  }).toString()}`
}

const itemCls = 'flex min-h-[44px] w-full items-center px-3 text-left text-base font-medium text-[#2c2c2a] hover:bg-gray-50'

/**
 * "Send a form" on a customer's file. Saved forms exist → lists them (tap one to open it prefilled) plus "Upload a new form";
 * none → straight to the send screen. `menu` styles it as a row in a menu, `button` as a neutral button. The caller decides who
 * may see it (canSendDocuments); this is for forms, never contracts or quotes.
 */
export default function SendFormButton({ customerId, opportunityId, name, email, variant = 'button', label = 'Send a form' }: { customerId: string; opportunityId: string; name?: string | null; email?: string | null; variant?: 'menu' | 'button'; label?: string }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [forms, setForms] = useState<Saved[]>([])
  const busy = useRef(false)
  const c = { customerId, opportunityId, name, email }

  async function tap() {
    if (busy.current) return
    busy.current = true
    try {
      const res = await fetch('/api/signing/templates', { cache: 'no-store' }).catch(() => null)
      const d = res && res.ok ? ((await res.json().catch(() => null)) as { templates?: Saved[] } | null) : null
      const list = d?.templates ?? []
      if (list.length === 0) return router.push(sendFormHref(c))
      setForms(list)
      setOpen(true)
    } finally {
      busy.current = false
    }
  }

  return (
    <>
      <button type="button" onClick={() => void tap()} className={variant === 'menu' ? itemCls : 'inline-flex h-11 min-w-[44px] items-center justify-center rounded-lg border border-gray-300 bg-white px-3 text-sm font-medium text-[#2c2c2a] hover:bg-gray-50'}>
        {label}
      </button>
      {open ? (
        <Dialog open onOpenChange={(o) => !o && setOpen(false)}>
          <DialogContent title="Send a form" description="Pick a saved form. Quotes and contracts are sent from the quote.">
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
      ) : null}
    </>
  )
}
