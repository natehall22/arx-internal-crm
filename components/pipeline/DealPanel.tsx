'use client'

/** A deal in the side panel on the Pipeline list. Overview from the list's own row; Notes is the Customer File's thread. */
import PhoneLink from '@/components/PhoneLink'
import ThreadPanel from '@/components/customer-file/ThreadPanel'
import { getInspectionOutcomeDisplay, type OpportunityListRow } from '@/components/opportunities/opportunity-list-shared'
import { StatusPill } from '@/components/ui/badge'
import { PanelCard, PanelFact, SidePanel } from '@/components/ui/side-panel'
import { formatDate } from '@/lib/format'
import type { InspectionOutcomeConfigRow } from '@/lib/inspection-outcomes'
import type { PanelGuard } from '@/lib/side-panel'

type Props = {
  dealId: string | null
  deal: OpportunityListRow | null
  loading: boolean
  tab: string | null
  onTabChange: (tab: string) => void
  onClose: () => void
  guard: PanelGuard
  outcomeLookup: Map<string, InspectionOutcomeConfigRow>
  inspectionWord: string
  typeLabel: string | null
}

export default function DealPanel({ dealId, deal, loading, tab, onTabChange, onClose, guard, outcomeLookup, inspectionWord, typeLabel }: Props) {
  const outcome = deal ? getInspectionOutcomeDisplay(deal.inspection_outcome, outcomeLookup) : null
  const phone = (deal?.leads as { phone?: string | null } | null | undefined)?.phone || (deal?.customers as { phone?: string | null } | null | undefined)?.phone
  const safeId = (dealId ?? '').replace(/[^A-Za-z0-9_-]/g, '')
  const tabs = deal
    ? [
        {
          value: 'overview',
          label: 'Overview',
          content: (
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-3">
                <PanelFact label="Assigned" empty={!deal.users?.full_name}>{deal.users?.full_name || 'Unassigned'}</PanelFact>
                <PanelFact label="Created">{deal.created_at ? formatDate(deal.created_at) : '—'}</PanelFact>
                <PanelFact label="Phone" empty={!phone}><PhoneLink value={phone} empty="No phone" className="inline-flex min-h-tap items-center underline" /></PanelFact>
                {typeLabel ? <PanelFact label="Type"><span className="capitalize">{typeLabel}</span></PanelFact> : null}
                <PanelFact label={`${inspectionWord} result`} empty={!outcome}>{outcome?.label ?? `No ${inspectionWord.toLowerCase()} yet`}</PanelFact>
              </div>
              <PanelFact label="Address" empty={!deal.address_text}>{deal.address_text || 'No address'}</PanelFact>
              {deal.inspection_notes ? (
                <PanelCard title={`${inspectionWord} notes`}>
                  <p className="whitespace-pre-wrap break-words">{deal.inspection_notes}</p>
                </PanelCard>
              ) : null}
            </div>
          ),
        },
        { value: 'notes', label: 'Notes', content: <ThreadPanel key={deal.id} customerId={deal.customer_id ?? ''} dealId={deal.id} variant="sheet" /> },
      ]
    : undefined
  return (
    <SidePanel
      open={dealId !== null}
      onClose={onClose}
      guard={guard}
      recordKey={dealId ?? undefined}
      returnFocusSelector={dealId ? `a[data-row-link][href^="/opportunities/${safeId}"]` : undefined}
      title={deal ? deal.leads?.homeowner_name || deal.customers?.name || deal.address_text || 'Deal' : 'Deal'}
      status={deal ? <StatusPill domain="opportunity" value={deal.status} /> : null}
      fullPageHref={deal ? `/opportunities/${deal.id}` : undefined}
      tabs={tabs}
      tab={tab}
      onTabChange={onTabChange}
    >
      <p>{loading ? 'Loading…' : "This deal isn't in your list."}</p>
    </SidePanel>
  )
}
