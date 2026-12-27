'use client'

import { Button } from '@/components/ui/button'
import { fireQuickAction } from '@/lib/customer-file/quick-events'

/** The phone bar's button when there is no next step: the same log sheet the quick-action box opens. */
export default function LogCallButton() {
  return <Button variant="secondary" className="flex-1 lg:hidden" onClick={() => fireQuickAction('log_contact')}>Log call</Button>
}
