'use client'

import { useRef } from 'react'

import RemindButton from '@/components/reminders/RemindButton'
import OneOffVisit from '@/components/service-plans/OneOffVisit'
import { MoreMenu, type MoreMenuItem } from '@/components/ui/more-menu'
import type { QuickCreateData } from '@/lib/home-actions'

/**
 * The home screens' one "Quick create" button: each item opens the create flow that already exists (the New lead page, the quote
 * builder, the one-off visit sheet, the New task sheet). Nothing to offer = no button.
 */
export function QuickCreate({ data, quiet = false }: { data: QuickCreateData; /** Something else on the screen is the next tap. */ quiet?: boolean }) {
  const visit = useRef<(() => void) | null>(null)
  const task = useRef<(() => void) | null>(null)
  const items: MoreMenuItem[] = [
    ...(data.leadHref ? [{ key: 'lead', label: 'New lead', href: data.leadHref }] : []),
    ...(data.quote ? [{ key: 'quote', label: data.quote.label, href: data.quote.href }] : []),
    ...(data.visitLabel ? [{ key: 'visit', label: data.visitLabel, onSelect: () => visit.current?.() }] : []),
    ...(data.task ? [{ key: 'task', label: 'New task', onSelect: () => task.current?.() }] : []),
  ]
  return (
    <>
      <MoreMenu items={items} label="+ Quick create" primary={!quiet} />
      {data.visitLabel ? <OneOffVisit hideTrigger startRef={visit} /> : null}
      {data.task ? <RemindButton refreshPage hideTrigger startRef={task} /> : null}
    </>
  )
}
