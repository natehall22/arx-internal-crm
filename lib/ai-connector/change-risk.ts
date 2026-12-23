/**
 * Which AI-prepared changes are LOW RISK (owner decision 2026-12-23, Nathan): catalog / price book, notes and contact logs,
 * new leads and customers, and scheduling. Only these may be approved several at a time (the batch list) or right in the
 * person's AI chat (MCP elicitation, if the company allows that tool). This is an ALLOW-list: a tool not named here — and
 * every tool added later until someone names it — stays one at a time on the signed-in review page. That covers anything
 * that moves money (cost lines, invoices, purchase orders, quotes, lot jobs, contest prizes), changes contract terms
 * (saved forms), hands out access (team members), states something to an insurance carrier or sends a customer message.
 */
export const LOW_RISK_CHANGE_TOOLS = [
  'add_note',
  'log_contact',
  'create_lead',
  'create_customer',
  'add_price_book_item',
  'change_price_book_item',
  'retire_price_book_item',
  'save_plan_template',
  'save_package',
  'reschedule_visit',
  'book_one_off_visit',
  'assign_visit_crew',
  'set_visit_time',
  'schedule_job_crew',
] as const

export type LowRiskChangeTool = (typeof LOW_RISK_CHANGE_TOOLS)[number]

export function isLowRiskChange(tool: string): tool is LowRiskChangeTool {
  return (LOW_RISK_CHANGE_TOOLS as readonly string[]).includes(tool)
}

/** Plain words for the owner's checklist (Settings for the AI connector). */
export const LOW_RISK_CHANGE_LABELS: Record<LowRiskChangeTool, string> = {
  add_note: 'Add a note',
  log_contact: 'Log a call, text or visit',
  create_lead: 'Add a lead',
  create_customer: 'Add a customer',
  add_price_book_item: 'Add a price book item',
  change_price_book_item: 'Change a price book item',
  retire_price_book_item: 'Retire or restore a price book item',
  save_plan_template: 'Save a plan template',
  save_package: 'Save a package',
  reschedule_visit: 'Move a visit',
  book_one_off_visit: 'Book a one-off visit',
  assign_visit_crew: 'Assign a crew to a visit',
  set_visit_time: 'Set a visit time window',
  schedule_job_crew: 'Schedule a crew on a job',
}

/**
 * The company's list of changes people may approve in their AI chat: `settings.aiConnector.chatApproveTools` (owners only,
 * /api/admin/ai-connector). Not set = every low-risk change (the safe default). Anything not low-risk is dropped, whatever
 * is stored.
 */
export function chatApproveToolsOf(stored: unknown): LowRiskChangeTool[] {
  if (!Array.isArray(stored)) return [...LOW_RISK_CHANGE_TOOLS]
  return LOW_RISK_CHANGE_TOOLS.filter((t) => stored.includes(t))
}

/** Owner input → the list to store, or an error. */
export function parseChatApproveTools(raw: unknown): { tools: LowRiskChangeTool[] } | { error: string } {
  if (!Array.isArray(raw) || raw.length > LOW_RISK_CHANGE_TOOLS.length * 2) return { error: 'Send a list of change types.' }
  for (const r of raw) if (typeof r !== 'string' || !isLowRiskChange(r)) return { error: `That change cannot be approved in chat: ${String(r).slice(0, 60)}` }
  return { tools: chatApproveToolsOf(raw) }
}
