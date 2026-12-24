/** What the owner's activity list calls each logged event. Browser-safe: no imports. The log itself never holds what was searched for. */
const TYPES: Record<string, readonly string[]> = {
  Customers: ['find_customer', 'get_customer', 'create_customer'],
  Jobs: ['find_job', 'get_job_summary', 'list_schedule', 'schedule_job_crew', 'make_lot_jobs', 'add_cost_line', 'development_summary'],
  Visits: ['list_visits', 'reschedule_visit', 'assign_visit_crew', 'set_visit_time', 'book_one_off_visit'],
  'Notes and contacts': ['get_thread', 'add_note', 'log_contact'],
  Leads: ['create_lead'],
  Money: ['list_invoices', 'draft_invoice', 'draft_purchase_order', 'draft_quote', 'revenue_by_service_and_source'],
  Reports: ['list_reports', 'run_report', 'what_needs_doing', 'gopher_findings'],
  'Prices and plans': ['list_price_book', 'list_plan_templates', 'add_price_book_item', 'change_price_book_item', 'retire_price_book_item', 'save_plan_template', 'save_package'],
  'People and crews': ['find_contact', 'list_crews', 'add_team_member', 'create_contest', 'approve_prize_request'],
  Forms: ['draft_saved_form'],
}

export const AUDIT_TYPES: readonly string[] = [...Object.keys(TYPES), 'Connections', 'Unknown requests']
export const AUDIT_RESULTS = ['ok', 'denied', 'error', 'rate_limited'] as const

const CONNECTIONS = ['oauth.%', 'mcp.%', 'settings.%']
const UNKNOWN = ['unknown:%']

/** Which log rows a record type covers: exact tool names (and their `change.<tool>` outcome) or patterns. */
export function auditTypeFilter(type: string): { tools: string[] } | { like: readonly string[] } | null {
  if (type === 'Connections') return { like: CONNECTIONS }
  if (type === 'Unknown requests') return { like: UNKNOWN }
  const tools = TYPES[type]
  return tools ? { tools: tools.flatMap((t) => [t, `change.${t}`]) } : null
}

export function auditTypeOf(tool: string): string | null {
  const t = tool.replace(/^change\./, '')
  for (const [type, tools] of Object.entries(TYPES)) if (tools.includes(t)) return type
  if (/^(oauth|mcp|settings)\./.test(tool)) return 'Connections'
  return tool.startsWith('unknown:') ? 'Unknown requests' : null
}

const REPORT = /^report:([A-Za-z0-9_-]{1,80})$/
/** The report's name for a run_report row, else null. */
export const auditReportName = (detail: string | null): string | null => detail?.match(REPORT)?.[1].replace(/[-_]+/g, ' ') ?? null
