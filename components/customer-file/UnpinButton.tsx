'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { X } from 'lucide-react'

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
    <button type="button" onClick={() => void unpin()} disabled={busy} aria-label="Unpin" title="Unpin" className="-my-2 -mr-3 ml-auto flex min-h-tap min-w-tap shrink-0 items-center justify-center text-ink"><X aria-hidden="true" className="h-4 w-4" strokeWidth={2} /></button>
  )
}
