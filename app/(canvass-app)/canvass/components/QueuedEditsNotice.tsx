'use client'

/**
 * What became of a pin change that waited on this phone, when it did not simply go through: the server refused it (the pin was
 * deleted, no access any more), or someone else had changed the same thing after the rep did and theirs stayed.
 */
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { fieldWords } from '@/lib/canvass-queued-edit'
import type { KeptNewer } from '../lib/offlineStore'

export type RefusedEdit = { id: string; where: string; reason: string }

const button = 'min-h-[48px] shrink-0 rounded-lg border-2 border-gray-900 bg-white px-4 text-base font-semibold text-gray-900'

export default function QueuedEditsNotice({ refused, kept, onRemove, onDismiss }: {
  refused: RefusedEdit[]
  kept: KeptNewer[]
  onRemove: (id: string) => void
  onDismiss: (id: string) => void
}) {
  if (refused.length === 0 && kept.length === 0) return null
  const remove = async (r: RefusedEdit) => {
    if (await confirmDialog({ title: `Remove your change to ${r.where}?`, description: 'It was not saved, and it will be gone from this phone.', confirmLabel: 'Remove', cancelLabel: 'Keep it', destructive: true })) onRemove(r.id)
  }
  return (
    <section role="status" className="max-h-[40dvh] space-y-3 overflow-y-auto border-b-2 border-amber-500 bg-white px-4 py-3 text-base text-gray-900">
      {refused.map((r) => (
        <div key={r.id} className="flex items-center justify-between gap-3">
          <p className="min-w-0 break-words">
            <strong>{r.where}:</strong> your change was not saved. {r.reason}
          </p>
          <button type="button" onClick={() => void remove(r)} className={button}>Remove</button>
        </div>
      ))}
      {kept.map((k) => (
        <div key={k.id} className="flex items-center justify-between gap-3">
          <p className="min-w-0 break-words">
            <strong>{k.where}:</strong> someone changed the {fieldWords(k.fields)} after you did, so theirs stayed.
          </p>
          <button type="button" onClick={() => onDismiss(k.id)} className={button}>OK</button>
        </div>
      ))}
    </section>
  )
}
