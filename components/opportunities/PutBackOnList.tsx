'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'

/** On a deal the inside sales list let go of: why it is not there, and the way back. */
export default function PutBackOnList({ opportunityId }: { opportunityId: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const putBack = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/opportunities/${opportunityId}/inside-sales-follow-up`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'put_back' }) })
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not put it back. Try again.')
      router.refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not put it back. Try again.')
      setBusy(false)
    }
  }
  return (
    <Card className="mb-4 flex flex-col gap-3 p-4 sm:mb-6 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-ui-base font-semibold text-ink">Not on the inside sales list</p>
        <p className="text-ui-sm text-ink">They did not answer. If they got in touch, put them back to be called.</p>
        {error ? <p role="alert" className="mt-1 text-ui-sm font-semibold text-ink">{error}</p> : null}
      </div>
      <Button variant="secondary" className="shrink-0" onClick={putBack} disabled={busy}>{busy ? 'Putting back…' : 'Put back on the list'}</Button>
    </Card>
  )
}
