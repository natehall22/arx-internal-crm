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
import { withRecordCap } from '@/lib/ai-connector/record-cap'
import type { McpTool, WriteSpec } from '@/lib/ai-connector/tools/types'

export const READ_TOOLS: readonly McpTool[] = [findCustomer, getCustomer, findJob, getJobSummary, listSchedule, listVisits, listInvoices, getThread, listReports, runReportTool, listCrews, findContact]

/**
 * Read tools, then the write tools (each only PREPARES a change) and `confirm_change` (status only; nothing here saves — only the person's Approve on the review page does). Write tools
 * are hidden from tools/list and refused unless the connection carries `crm:write` AND the company's "AI can make changes"
 * switch is on. The AI insights tools (INSIGHTS_TOOLS, a paid add-on) are hidden and refused unless the company's `aiInsights` switch is on. Adding a tool here puts it in tools/list, under the same checks, audit and daily customer-record limit as the rest.
 */
export const MCP_TOOLS: readonly McpTool[] = [...READ_TOOLS, ...INSIGHTS_TOOLS, ...WRITE_TOOLS, createContestTool, approvePrizeRequestTool, addTeamMemberTool, draftSavedFormTool, ...PRICING_READ_TOOLS, ...PRICING_WRITE_TOOLS, draftQuote, ...SCHEDULE_WRITE_TOOLS, confirmChangeTool].map((t) => withRecordCap(t as McpTool))

export function toolByName(name: string): McpTool | undefined {
  return MCP_TOOLS.find((t) => t.name === name)
}

/**
 * Every change tool (it has a `write` spec), from the ONE registry above. The review page, the batch approve and the in-chat
 * approval all resolve a stored change through this, so a tool added to MCP_TOOLS can always be approved (2026-12-23: the
 * review page used to look only in WRITE_TOOLS, so price book, scheduling, team, forms, quote and contest changes could
 * never be approved — "tool_unknown").
 */
export function changeToolByName(name: string): (McpTool & { write: WriteSpec<never> }) | undefined {
  const t = MCP_TOOLS.find((x) => x.name === name) as (McpTool & { write?: WriteSpec<never> }) | undefined
  return t && t.write ? (t as McpTool & { write: WriteSpec<never> }) : undefined
}
