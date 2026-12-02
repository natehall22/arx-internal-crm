'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'

/** Finishes a reminder through the existing PATCH /api/reminders/<id>; the strip then refreshes. */
export default function ReminderDoneButton({ id }: { id: string }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [err, setErr] = useState(false)
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        disabled={pending}
        onClick={async () => {
          const res = await fetch(`/api/reminders/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ done: true }) }).catch(() => null)
          if (!res?.ok) return setErr(true)
          start(() => router.refresh())
        }}
      >
        Done
      </Button>
      {err && <span role="alert" className="text-ui-sm text-danger">Could not save</span>}
    </>
  )
}
