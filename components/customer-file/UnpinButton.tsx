'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { toast } from '@/components/ui/toast'

/** Takes a pinned alert off the header, through the same message route the notes use. */
export default function UnpinButton({ messageId }: { messageId: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  async function unpin() {
    setBusy(true)
    const res = await fetch(`/api/threads/messages/${messageId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'unpin' }) }).catch(() => null)
    setBusy(false)
    if (!res?.ok) return void toast.error(((await res?.json().catch(() => ({}))) as { error?: string } | undefined)?.error || 'Could not unpin')
    router.refresh()
  }
  return (
    <button type="button" onClick={() => void unpin()} disabled={busy} className="-my-2 ml-auto min-h-tap shrink-0 px-2 text-ui-sm font-semibold text-ink underline">Unpin</button>
  )
}
