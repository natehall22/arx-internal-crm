/**
 * The pipeline by stage (Nathan, 2026-12-02). VIEW ONLY: this decides which tab a record is listed under; it never changes a
 * stored status, table, report or dashboard count.
 *
 *   LEAD        no quote yet (includes a deal still at the inspection / estimate-visit step)
 *   OPPORTUNITY a quote is saved, presented or not (Nathan, 2026-12-24), not signed / approved
 *   (won)       signed a quote: the deal is a customer and lives on the Customers page and the Jobs board, not in the pipeline
 *
 * One home per deal. A lead that has a deal that the viewer can see is that deal: while the deal is still a LEAD the lead row
 * stands for it in the Leads tab (its Opportunity column opens the deal); once a quote is saved the lead row leaves the Leads
 * tab and the deal row appears under Opportunities; once it is won the lead row is gone too (the Customers page has it).
 * Pure and client-safe: the one home of the rule.
 */

export const PIPELINE_STAGES = ['lead', 'opportunity'] as const
export type PipelineStage = (typeof PIPELINE_STAGES)[number]

/**
 * A deal is still OPEN while its status is `open` or `in_progress` (the inspection ran and the deal is moving to close:
 * app/api/inspections/status, contingency signing). Won and lost are closed. The one list: the forecast, the dashboard's Open
 * pipeline and Deals by stage all read it.
 */
export const OPEN_DEAL_STATUSES = ['open', 'in_progress'] as const

export function dealIsOpen(status: string | null | undefined): boolean {
  return (OPEN_DEAL_STATUSES as readonly string[]).includes(String(status ?? '').toLowerCase())
}

/** A quote that left draft. The stage reads it only for a LOST deal. */
export const QUOTE_SENT_PROPOSAL_STATUSES = ['sent', 'viewed', 'accepted', 'declined', 'expired'] as const

/**
 * Does this deal have a quote, for its stage? Any saved quote counts, a draft included; one the customer declined does not, so a deal with
 * only declined quotes is a lead again. A lost deal stays where it was filed (Nathan, 2026-12-24): there only a quote that left draft counts.
 * Mirrored in SQL by public.pipeline_visible_deals (the tickers).
 */
export function dealIsQuoted(dealStatus: string | null | undefined, quoteStatuses: ReadonlyArray<string | null | undefined>): boolean {
  const lost = String(dealStatus ?? '').toLowerCase() === 'lost'
  return quoteStatuses.some((q) => {
    const s = String(q ?? '').toLowerCase()
    return lost ? (QUOTE_SENT_PROPOSAL_STATUSES as readonly string[]).includes(s) : s !== '' && s !== 'declined'
  })
}

/**
 * Won wins (a signed deal is a customer even if its quote row is odd). When the viewer's won deals live on the Customers page
 * (`wonIsCustomer`, see wonGoesToCustomers in lib/pipeline-stage-db.ts) it is in no pipeline tab; for everyone else it stays in the
 * Opportunities tab, as before. Otherwise a quote (`dealIsQuoted`) makes it an opportunity; else a lead.
 */
export function dealStage(deal: { status?: string | null }, quoted: boolean, wonIsCustomer: boolean): PipelineStage | 'won' {
  if (String(deal.status ?? '').toLowerCase() === 'won') return wonIsCustomer ? 'won' : 'opportunity'
  return quoted ? 'opportunity' : 'lead'
}

/** Normalises a ?stage= value; anything else is "no stage". */
export function parseStage(value: string | null | undefined): PipelineStage | null {
  const v = String(value ?? '').toLowerCase()
  return (PIPELINE_STAGES as readonly string[]).includes(v) ? (v as PipelineStage) : null
}

/**
 * Stage tabs are for people who work the whole pipeline. Field roles (setter, canvasser) and inside-sales workers keep exactly the
 * lists they have today, and so does anyone who cannot open Opportunities (their lead rows would lose a deal they cannot see).
 */
export function usesPipelineTabs(input: { role?: string | null; canViewOpportunities: boolean; insideSalesScoped: boolean }): boolean {
  const role = String(input.role ?? '')
  if (!input.canViewOpportunities || input.insideSalesScoped) return false
  return !['canvasser', 'setter', 'setter_manager'].includes(role)
}

/** The Leads list's own "can this person see inbound leads" rule (was inline on the page; the stage logic needs the same answer). */
export function canViewInboundList(input: { role?: string | null; fullAccess: boolean; hasInboundPermission: boolean }): boolean {
  return input.fullAccess || ['admin', 'regional_manager', 'operations'].includes(String(input.role ?? '')) || input.hasInboundPermission
}

/** The Leads list hides inbound leads from people who may not see them, unless the lead is theirs (applied in the browser today). */
export function leadShownInList(lead: { channel?: string | null; owner_user_id?: string | null }, viewerId: string, canViewInbound: boolean): boolean {
  return canViewInbound || lead.channel === 'outbound' || !lead.channel || lead.owner_user_id === viewerId
}

export type StageLead = { id: string }
export type StageDeal = { id: string; lead_id: string | null; status?: string | null; quoted: boolean }

export type PipelineItem =
  | { kind: 'lead'; id: string; stage: 'lead' }
  | { kind: 'deal'; id: string; stage: PipelineStage; leadId: string | null }

/**
 * The partition both lists follow, written once for the tests and the server:
 *  - `visibleLeads` = lead rows this viewer sees in the Leads list, `visibleDeals` = deals this viewer sees in Opportunities.
 *  - Leads tab = lead rows with no visible deal, lead rows whose deal is still a LEAD (the row stands for the deal), and stage-LEAD
 *    deals the viewer has no lead row for (a closer's deal on a setter's lead, a deal made without a lead).
 *  - Opportunities tab = deal rows with a quote (lost ones with a quote that was sent).
 *  - Won deals are in neither tab when `wonIsCustomer` (they are on the Customers page); otherwise they stay in the Opportunities tab.
 * Every lead row and every non-won deal appears in exactly one item.
 */
export function partitionPipeline(visibleLeads: readonly StageLead[], visibleDeals: readonly StageDeal[], wonIsCustomer: boolean): Record<PipelineStage, PipelineItem[]> {
  const out: Record<PipelineStage, PipelineItem[]> = { lead: [], opportunity: [] }
  const leadIds = new Set(visibleLeads.map((l) => l.id))
  const dealsByLead = new Map<string, StageDeal[]>()
  for (const d of visibleDeals) {
    if (d.lead_id) dealsByLead.set(d.lead_id, [...(dealsByLead.get(d.lead_id) ?? []), d])
  }
  for (const l of visibleLeads) {
    const deals = dealsByLead.get(l.id) ?? []
    // A lead row leaves the Leads tab only when every deal it has moved past LEAD (so none of its deals is left without a home).
    const stillLead = deals.length === 0 || deals.some((d) => dealStage(d, d.quoted, wonIsCustomer) === 'lead')
    if (stillLead) out.lead.push({ kind: 'lead', id: l.id, stage: 'lead' })
  }
  for (const d of visibleDeals) {
    const stage = dealStage(d, d.quoted, wonIsCustomer)
    if (stage === 'won') continue
    if (stage === 'lead') {
      // Represented by its lead row when the viewer has one; otherwise the deal row itself.
      if (!d.lead_id || !leadIds.has(d.lead_id)) out.lead.push({ kind: 'deal', id: d.id, stage, leadId: d.lead_id })
    } else {
      out[stage].push({ kind: 'deal', id: d.id, stage, leadId: d.lead_id })
    }
  }
  return out
}

/**
 * Records that match the active filters but sit somewhere else (nothing is dropped: the page says so and links there).
 * Lead-stage deals live in the Leads tab (a different page); won deals are customers (the Customers page).
 */
export function matchesInOtherTabs<T extends { list_stage?: string | null }>(
  matching: readonly T[],
  activeStage: PipelineStage
): Record<PipelineStage | 'won', number> {
  const out: Record<PipelineStage | 'won', number> = { lead: 0, opportunity: 0, won: 0 }
  for (const d of matching) {
    const raw = String(d.list_stage ?? '').toLowerCase()
    const s = raw === 'won' ? 'won' : (parseStage(raw) ?? 'lead')
    if (s !== activeStage) out[s] += 1
  }
  return out
}
