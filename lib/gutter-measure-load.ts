/**
 * The reads the crew run sheet needs for gutters, kept apart from lib/area-measure-db.ts on purpose: the run sheet is also part
 * of a browser bundle, so nothing here may import the request layer (auth, next/server).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { propertyAddressKey } from '@/lib/address-key'
import { GUTTER_SETTINGS_KEY, gutterFromRow, resolveGutterSettings, type GutterMeasurement, type GutterSettings } from '@/lib/gutter-measure'
import { orgDb } from '@/lib/supabase/org-db'

export function isAreaMeasureNotReady(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false
  const message = error.message ?? ''
  return error.code === '42P01' || error.code === 'PGRST205' || (/area_measurements/.test(message) && /does not exist|schema cache/.test(message))
}

export type MeasurementKind = 'yard' | 'gutter'

/** The kind filter, applied INSIDE the query: a caller that asks for one row must get the newest of its own kind. */
export function ofKind<Q>(query: Q, kind: MeasurementKind): Q {
  const q = query as unknown as { is(c: string, v: null): Q; not(c: string, op: string, v: null): Q }
  return kind === 'yard' ? q.is('totals->gutter', null) : q.not('totals->gutter', 'is', null)
}

/**
 * The gutter measurement that belongs to ONE deal. A row saved on the deal always wins; only with none does a row saved on its
 * lead before the deal existed (no deal id) count, and only when it was measured at the deal's address (a lead and its deal can
 * be a house or two apart). Never a row saved on another deal that shares the lead or the customer. The quote, the deal page and
 * the crew view all read this.
 */
export async function loadDealGutter(admin: SupabaseClient, orgId: string, dealId: string): Promise<GutterMeasurement | null> {
  const db = orgDb(admin, orgId)
  const base = () => ofKind(db.from('area_measurements').select('*'), 'gutter')
  const newest = { ascending: false }
  const rowsOf = ({ data, error }: { data: unknown; error: { code?: string; message?: string } | null }) => {
    if (error && !isAreaMeasureNotReady(error)) throw new Error(error.message)
    return (data ?? []) as Array<Record<string, unknown>>
  }
  const read = (row: Record<string, unknown>) => gutterFromRow(row as Parameters<typeof gutterFromRow>[0])

  const own = rowsOf(await base().eq('opportunity_id', dealId).order('created_at', newest).limit(1))
  if (own[0]) return read(own[0])

  const { data: deal } = await db.from('opportunities').select('lead_id, address_text').eq('id', dealId).maybeSingle()
  const d = deal as { lead_id: string | null; address_text: string | null } | null
  if (!d?.lead_id) return null
  const lead = rowsOf(await base().eq('lead_id', d.lead_id).is('opportunity_id', null).order('created_at', newest).limit(20))
  const wanted = propertyAddressKey(d.address_text)
  const row = lead.find((r) => !wanted || propertyAddressKey(r.address_text as string | null) === wanted)
  return row ? read(row) : null
}

export async function loadGutterSettings(admin: SupabaseClient, orgId: string): Promise<GutterSettings> {
  const { data } = await admin.from('orgs').select(`stored:settings->${GUTTER_SETTINGS_KEY}`).eq('id', orgId).maybeSingle()
  return resolveGutterSettings((data as { stored?: unknown } | null)?.stored)
}
