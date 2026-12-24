/**
 * The reads the crew run sheet needs for gutters, kept apart from lib/area-measure-db.ts on purpose: the run sheet is also part
 * of a browser bundle, so nothing here may import the request layer (auth, next/server).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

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
 * The gutter measurement that belongs to ONE deal: saved on this deal, or on its lead before the deal existed (no deal id).
 * Never a row saved on another deal that shares the lead or the customer. The quote, the deal page and the crew view all read this.
 */
export async function loadDealGutter(admin: SupabaseClient, orgId: string, dealId: string, leadId: string | null): Promise<GutterMeasurement | null> {
  const db = orgDb(admin, orgId)
  const base = () => ofKind(db.from('area_measurements').select('*'), 'gutter')
  const newest = { ascending: false }
  const results = await Promise.all([
    base().eq('opportunity_id', dealId).order('created_at', newest).limit(1),
    ...(leadId ? [base().eq('lead_id', leadId).is('opportunity_id', null).order('created_at', newest).limit(1)] : []),
  ])
  const found: Array<Record<string, unknown>> = []
  for (const { data, error } of results) {
    if (error) {
      if (isAreaMeasureNotReady(error)) return null
      throw new Error(error.message)
    }
    found.push(...((data ?? []) as Array<Record<string, unknown>>))
  }
  found.sort((a, b) => (String(a.created_at) < String(b.created_at) ? 1 : -1))
  return found[0] ? gutterFromRow(found[0] as Parameters<typeof gutterFromRow>[0]) : null
}

export async function loadGutterSettings(admin: SupabaseClient, orgId: string): Promise<GutterSettings> {
  const { data } = await admin.from('orgs').select(`stored:settings->${GUTTER_SETTINGS_KEY}`).eq('id', orgId).maybeSingle()
  return resolveGutterSettings((data as { stored?: unknown } | null)?.stored)
}
