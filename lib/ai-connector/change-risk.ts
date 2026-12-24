/**
 * HOW each AI-prepared change may be approved: the ONE server list (security review 2026-12-23, H1). Two short allow-lists;
 * a change tool in neither, which includes every tool added later until someone names it here, is approved ONE AT A TIME on
 * its own signed-in CRM page.
 *   chat  = may also be approved by a form in the person's AI app. Our server cannot tell a person's answer from one the AI
 *           app made up, so only changes that do no harm if nobody was asked belong here. Never prices, money, contracts,
 *           carriers, customers' contact details, anything a customer receives, crews and schedules, people or permissions.
 *   batch = may be approved with others on the signed-in list (/ai-changes), where every line of every change is shown. Never
 *           money, contract terms, carrier statements, or a change that can send or move a customer message (visit bookings).
 */
export const CHAT_APPROVE_TOOLS = ['add_note', 'log_contact', 'create_lead'] as const
export type ChatApproveTool = (typeof CHAT_APPROVE_TOOLS)[number]

/** Tool → the group heading on the list page. */
const BATCH_GROUPS: Record<string, string> = {
  add_price_book_item: 'New price book items',
  change_price_book_item: 'Price book changes',
  retire_price_book_item: 'Price book items to retire or restore',
  save_plan_template: 'Plan templates',
  save_package: 'Packages',
  add_note: 'Notes',
  log_contact: 'Contact logs',
  create_lead: 'New leads',
  create_customer: 'Customers',
  assign_visit_crew: 'Visit crews',
  schedule_job_crew: 'Job crews',
}

export const isChatApproveTool = (tool: string): tool is ChatApproveTool => (CHAT_APPROVE_TOOLS as readonly string[]).includes(tool)
export const isBatchApproveTool = (tool: string): boolean => Object.prototype.hasOwnProperty.call(BATCH_GROUPS, tool)
export const batchGroupOf = (tool: string): string => (isBatchApproveTool(tool) ? BATCH_GROUPS[tool] : 'Other changes')

/**
 * The person's own "yes" to chat approval, kept on the connection (`ai_oauth_grants.scopes`) as one entry PER TOOL. Connections
 * made before this have none, so they get the CRM link until the person connects again and ticks the box; a tool added to the
 * list later is not covered by an old yes either. Never advertised, never taken from what an app asks for, never sent to it.
 */
const CHAT_CONSENT = 'chat_approve:'
export const chatConsentScopes = (): string[] => CHAT_APPROVE_TOOLS.map((t) => `${CHAT_CONSENT}${t}`)
export const isChatConsentScope = (scope: string): boolean => scope.startsWith(CHAT_CONSENT)
export const chatConsented = (scopes: readonly string[] | undefined, tool: string): boolean => !!scopes && scopes.includes(`${CHAT_CONSENT}${tool}`)

/** What the consent page, the owner screen and Connect your AI call the chat list. Keep in step with CHAT_APPROVE_TOOLS (tested). */
export const CHAT_APPROVE_WORDS: Record<ChatApproveTool, string> = {
  add_note: 'Add a note',
  log_contact: 'Log a call, text or visit',
  create_lead: 'Add a new lead',
}
