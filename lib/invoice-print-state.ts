/** What the printed invoice shows for money: a draft says so and asks for nothing yet, a void invoice says VOID (never a balance or pay instructions), else PAID or the balance. */
export type InvoicePrintState = { kind: 'draft' | 'void' | 'paid' | 'due'; showBalance: boolean; showPayInstructions: boolean; showDueDate: boolean }

export function invoicePrintState(status: string | null | undefined, balanceCents: number): InvoicePrintState {
  if (status === 'void') return { kind: 'void', showBalance: false, showPayInstructions: false, showDueDate: false }
  if (status === 'draft') return { kind: 'draft', showBalance: true, showPayInstructions: false, showDueDate: true }
  if (balanceCents <= 0) return { kind: 'paid', showBalance: true, showPayInstructions: false, showDueDate: false }
  return { kind: 'due', showBalance: true, showPayInstructions: true, showDueDate: true }
}
