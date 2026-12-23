import { findCustomer, findJob } from '@/lib/ai-connector/tools/search'
import { getCustomer } from '@/lib/ai-connector/tools/customer'
import { getJobSummary, listSchedule } from '@/lib/ai-connector/tools/jobs'
import { listVisits } from '@/lib/ai-connector/tools/visits'
import { listInvoices } from '@/lib/ai-connector/tools/invoices'
import { getThread } from '@/lib/ai-connector/tools/thread'
import { findContact } from '@/lib/ai-connector/tools/directory'
import { listReports, runReportTool } from '@/lib/ai-connector/tools/reports'
import { confirmChangeTool } from '@/lib/ai-connector/tools/confirm'
import { WRITE_TOOLS } from '@/lib/ai-connector/tools/writes'
import { draftQuote } from '@/lib/ai-connector/tools/quote'
import { listCrews, SCHEDULE_WRITE_TOOLS } from '@/lib/ai-connector/tools/schedule'
import { approvePrizeRequestTool, createContestTool } from '@/lib/ai-connector/tools/sisu'
import { addTeamMemberTool } from '@/lib/ai-connector/tools/team'
import { draftSavedFormTool } from '@/lib/ai-connector/tools/forms'
import { PRICING_READ_TOOLS, PRICING_WRITE_TOOLS } from '@/lib/ai-connector/tools/pricing'
import { INSIGHTS_TOOLS } from '@/lib/ai-connector/tools/insights'
import type { McpTool } from '@/lib/ai-connector/tools/types'

export const READ_TOOLS: readonly McpTool[] = [findCustomer, getCustomer, findJob, getJobSummary, listSchedule, listVisits, listInvoices, getThread, listReports, runReportTool, listCrews, findContact]

/**
 * Read tools, then the write tools (each only PREPARES a change) and `confirm_change` (status only; nothing here saves — only the person's Approve on the review page does). Write tools
 * are hidden from tools/list and refused unless the connection carries `crm:write` AND the company's "AI can make changes"
 * switch is on. The AI insights tools (INSIGHTS_TOOLS, a paid add-on) are hidden and refused unless the company's `aiInsights` switch is on. Adding a tool here puts it in tools/list, under the same checks and audit as the rest.
 */
export const MCP_TOOLS: readonly McpTool[] = [...READ_TOOLS, ...INSIGHTS_TOOLS, ...WRITE_TOOLS, createContestTool, approvePrizeRequestTool, addTeamMemberTool, draftSavedFormTool, ...PRICING_READ_TOOLS, ...PRICING_WRITE_TOOLS, draftQuote, ...SCHEDULE_WRITE_TOOLS, confirmChangeTool] as readonly McpTool[]

export function toolByName(name: string): McpTool | undefined {
  return MCP_TOOLS.find((t) => t.name === name)
}
