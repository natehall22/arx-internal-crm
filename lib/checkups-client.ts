/** Browser side of the checkup writes: one PATCH helper for the list and the Customer File card. */
import { toast } from '@/components/ui/toast'

export type CheckupPatchReply = { ok: boolean; warning: string | null; calendar: string | null }

export async function patchCheckup(id: string, payload: Record<string, unknown>): Promise<CheckupPatchReply> {
  const res = await fetch(`/api/ops/checkups/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    toast.error(data.error || 'Could not save')
    return { ok: false, warning: null, calendar: null }
  }
  return { ok: true, warning: typeof data.warning === 'string' ? data.warning : null, calendar: typeof data.calendar === 'string' ? data.calendar : null }
}
