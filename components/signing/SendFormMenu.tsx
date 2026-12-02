'use client'

import { MoreMenu } from '@/components/ui/more-menu'
import { useSendForm } from '@/components/signing/SendFormButton'

/** The Customer File header's "More" menu (today only "Send a form"). Rendered only for people who may send forms. */
export default function SendFormMenu(props: { customerId: string; opportunityId: string; name?: string | null; email?: string | null }) {
  const f = useSendForm(props)
  return (
    <>
      <MoreMenu items={[{ key: 'send-form', label: f.busy ? 'Opening…' : 'Send a form', disabled: f.busy, onSelect: () => void f.start() }]} />
      {f.dialog}
    </>
  )
}
