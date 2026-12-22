/**
 * What the Fleet & equipment screen loads (the page and GET /api/equipment, one loader). Managers get the people, crews, the ONE
 * machine list (lib/time-tracking-db.ts loadEquipmentChoices, the truck-sheet machines) and today's crew checks; everyone else only
 * their own list. Nothing here is money.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { listEquipment, listStockCrews, listStockPeople, type EquipmentRow, type StockActor } from '@/lib/equipment-db'
import { loadCrewChecks, type CrewCheckRow } from '@/lib/equipment-logs-db'

export type EquipmentData = {
  ready: boolean
  /** Migration 202612220090 applied: kinds, crews, logs, problems. */
  fleet: boolean
  rows: EquipmentRow[]
  today?: string
  manage: boolean
  people: Array<{ id: string; name: string }>
  crews: Array<{ id: string; name: string }>
  machines: Array<{ id: string; name: string }>
  crewChecks: CrewCheckRow[]
}

export async function loadEquipmentPageData(admin: SupabaseClient, actor: StockActor, now = new Date()): Promise<EquipmentData> {
  const list = await listEquipment(admin, actor, now)
  if (!list.ready) return { ready: false, fleet: false, rows: [], manage: actor.manage, people: [], crews: [], machines: [], crewChecks: [] }
  if (!actor.manage) return { ready: true, fleet: list.fleet && list.logs, rows: list.rows, today: list.today, manage: false, people: [], crews: [], machines: [], crewChecks: [] }
  const fleet = list.fleet && list.logs
  const [people, crews, machines, crewChecks] = await Promise.all([
    listStockPeople(admin, actor.orgId),
    fleet ? listStockCrews(admin, actor.orgId) : Promise.resolve([]),
    fleet ? import('@/lib/time-tracking-db').then((m) => m.loadEquipmentChoices(admin, actor.orgId)).catch(() => []) : Promise.resolve([]),
    fleet ? loadCrewChecks(admin, actor.orgId, now).catch(() => []) : Promise.resolve([]),
  ])
  return { ready: true, fleet, rows: list.rows, today: list.today, manage: true, people, crews, machines, crewChecks }
}
