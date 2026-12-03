/** Plain words for a payout role. Light on purpose (no server imports) so client screens and the pay documents can share it. */
const ROLE_WORDS: Record<string, string> = {
  sales_rep: 'closer',
  owner: 'closer',
  setter: 'setter',
  inspector: 'inspection',
  self_gen: 'self-generated lead',
  setter_manager_override: 'setter manager override', // roofing-ok: moved verbatim from payroll-pay-week.ts (its baseline entry shrinks by one); the stored role name of the comp-plan row
  closer_manager_override: 'sales manager override',
  field_manager: 'manager override',
  senior_manager: 'manager override',
  custom: 'custom line',
}
export const payoutRoleWord = (role: string) => ROLE_WORDS[role] ?? role.replace(/_/g, ' ')
