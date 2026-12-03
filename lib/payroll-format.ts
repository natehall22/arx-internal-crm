import { adjustmentPayTypeLabel } from '@/lib/payroll-pay-sheet'

export function formatPayrollMoney(n: number | null | undefined): string {
  const v = Number(n) || 0
  return v.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
}

export function formatParticipantRoleLabel(role: string): string {
  if (role === 'owner' || role === 'closer') return 'Closer'
  if (role === 'sales_rep') return 'Sales rep'
  if (role === 'setter') return 'Setter'
  if (role === 'inspector') return 'Inspector'
  if (role === 'field_manager') return 'Field manager'
  if (role === 'senior_manager') return 'Senior manager'
  if (role === 'setter_manager_override') return 'Setter manager override'
  if (role === 'closer_manager_override') return 'Sales manager override'
  if (role === 'self_gen') return 'Self-generated'
  if (role === 'partner_owner') return 'Referral partner owner'
  return role.replace(/_/g, ' ')
}

export function holdStatusLabel(
  status: 'held_till_install' | 'released' | 'paid' | null
): string {
  if (status === 'held_till_install') return 'Held till Install'
  if (status === 'released') return 'Released'
  if (status === 'paid') return 'Paid'
  return '—'
}

export function holdStatusClass(
  status: 'held_till_install' | 'released' | 'paid' | null
): string {
  if (status === 'held_till_install') return 'bg-amber-100 text-amber-900'
  if (status === 'released') return 'bg-green-100 text-green-800'
  if (status === 'paid') return 'bg-brand-100 text-brand-900'
  return 'bg-gray-100 text-gray-600'
}

/**
 * The statement screen's and email's label for the one adjustments total: the distinct pay-type words of the adjustments, from the SAME
 * rule the PDF rows use (`adjustmentPayTypeLabel`), joined with " & ". No adjustments = "Fixes". Pure.
 */
export function adjustmentsLabel(adjustments: ReadonlyArray<{ kind: string; jobId?: string | null; amount?: number }> | undefined, labels: Record<string, string> = {}): string {
  const words: string[] = []
  for (const a of adjustments ?? []) {
    const w = adjustmentPayTypeLabel({ kind: a.kind, jobId: a.jobId, amount: a.amount ?? 0 }, labels)
    if (!words.includes(w)) words.push(w)
  }
  return words.length === 0 ? 'Fixes' : words.join(' & ')
}

/** The signed amount the server stores: Add money = +, Take money back = −. Pure. */
export function signedFixAmount(dir: 'add' | 'take' | null, amount: string): number {
  const n = Math.abs(Number(amount))
  return dir === 'take' ? -n : n
}
