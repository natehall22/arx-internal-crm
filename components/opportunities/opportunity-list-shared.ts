import { statusPillClass } from '@/lib/status'
import type { CSSProperties } from 'react'
import {
  getInspectionOutcomeConfig,
  type InspectionOutcomeConfigRow,
} from '@/lib/inspection-outcomes'

export type OpportunityListRow = {
  id: string
  lead_id: string | null
  customer_id: string | null
  owner_user_id: string | null
  address_text: string | null
  project_type: string
  status: string
  created_at: string
  customers: { name: string } | null
  leads: { homeowner_name: string } | null
  users: { full_name: string } | null
  inspection_outcome: string | null
  inspection_notes: string | null
  inspection_date: string | null
  /** For the search only (digits find the person); the list does not draw them. */
  lead_phone?: string | null
  customer_phone?: string | null
}

export const opportunityStatusColors: Record<string, string> = Object.fromEntries(
  ['open', 'in_progress', 'negotiation', 'won', 'lost'].map((s) => [s, statusPillClass('opportunity', s)])
)

export type OutcomeBadge = { label: string; color: string; style?: CSSProperties }

/** Badge from org-loaded outcomes Map (see `/api/inspections/outcomes`) plus canonical defaults when needed. */
export function getInspectionOutcomeDisplay(
  outcome: string | null | undefined,
  lookup: Map<string, InspectionOutcomeConfigRow>
): OutcomeBadge | null {
  if (!outcome) return null
  const row =
    lookup.get(outcome) ||
    lookup.get(outcome.toLowerCase()) ||
    getInspectionOutcomeConfig(Array.from(lookup.values()), outcome)
  if (!row) {
    const words = outcome.replace(/_/g, ' ')
    const label = words.replace(/\b\w/g, (c) => c.toUpperCase())
    return { label, color: 'bg-gray-100 text-gray-800' }
  }
  if (row.color?.startsWith('#')) {
    return {
      label: row.label,
      // The text follows the theme: a fixed dark ink was unreadable on the faint tint in dark mode.
      color: 'text-ink',
      style: { backgroundColor: `${row.color}26` },
    }
  }
  return { label: row.label, color: 'bg-gray-100 text-gray-800' }
}
