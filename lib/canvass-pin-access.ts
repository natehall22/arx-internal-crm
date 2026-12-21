/**
 * May this person see this canvass pin (a `leads` row)? The single-pin form of the map's own rules, for tools that act on one pin
 * by id (pin follow-ups, the task that links to a pin). Same answer as the map:
 *  - the pin is this company's (`orgDb`), is on the map (has lat + lng, the map's own filter) and inside the person's work-category limit (`loadCategoryScope` + `leadInScope` rule);
 *  - managers (`CANVASS_PIN_MANAGER_ROLES`) and super admins, or `canvass_pin_visibility` = org (the default): every pin;
 *  - territory: the pin's point sits inside one of the person's / their team's work areas;
 *  - own / team / region: the pin's owner or first pinner is the person, or someone on their team / region.
 * Read failures answer "no" (fails closed). The map routes (`/api/canvass/data`, `/api/canvass/leads/viewport`) still carry their own
 * list-shaped copies of the role list and the visibility branches (KR-115).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { categoryAllowed, loadCategoryScope } from '@/lib/category-scope'
import { fetchExteriorRingsForUser, leadLngLatInRings } from '@/lib/canvass-territories'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

/** Roles that see every pin of the company whatever their visibility setting (same list as the map routes). */
export const CANVASS_PIN_MANAGER_ROLES = ['owner', 'admin', 'regional_manager', 'sales_manager', 'operations'] as const

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type VisiblePin = { id: string; address_text: string | null; lat: number | null; lng: number | null }

type PinRow = VisiblePin & { owner_user_id: string | null; pin_attributed_user_id: string | null; category?: string | null }
type Viewer = { id: string; role: string | null; is_super_admin: boolean | null; active: boolean | null; canvass_pin_visibility: string | null; team_id: string | null; region_id: string | null }

/** The pin when this person may see it, else null (missing, another company's, outside their limit or their visibility). */
export async function canvassPinVisibleTo(admin: SupabaseClient, orgId: string, userId: string, leadId: unknown): Promise<VisiblePin | null> {
  if (typeof leadId !== 'string' || !UUID_RE.test(leadId) || !UUID_RE.test(userId)) return null
  const db = orgDb(admin, orgId)
  const [{ data: me, error: meErr }, pinRes] = await Promise.all([
    db.from('users').select('id, role, is_super_admin, active, canvass_pin_visibility, team_id, region_id').eq('id', userId).maybeSingle(),
    db.from('leads').select('id, address_text, lat, lng, owner_user_id, pin_attributed_user_id, category').eq('id', leadId).maybeSingle(),
  ])
  let pinData = pinRes.data as PinRow | null
  if (pinRes.error) {
    if (!isMissingColumn(pinRes.error, 'category')) return null
    const again = await db.from('leads').select('id, address_text, lat, lng, owner_user_id, pin_attributed_user_id').eq('id', leadId).maybeSingle()
    if (again.error) return null
    pinData = again.data as PinRow | null
  }
  const viewer = me as Viewer | null
  if (meErr || !viewer || viewer.active === false || !pinData) return null
  const pin = pinData
  // Only a real pin: the map shows a lead only when it has a point (lat + lng), so a plain sales lead is not a pin.
  if (pin.lat == null || pin.lng == null) return null
  const scope = await loadCategoryScope(admin, orgId, { id: userId })
  if (!categoryAllowed(scope, pin.category ?? null)) return null
  const out: VisiblePin = { id: pin.id, address_text: pin.address_text, lat: pin.lat, lng: pin.lng }

  const visibility = viewer.canvass_pin_visibility || 'org'
  const manager = viewer.is_super_admin === true || (CANVASS_PIN_MANAGER_ROLES as readonly string[]).includes(String(viewer.role ?? ''))
  if (manager || visibility === 'org') return out
  if (visibility === 'territory') {
    const lng = Number(pin.lng)
    const lat = Number(pin.lat)
    if (pin.lng == null || pin.lat == null || Number.isNaN(lng) || Number.isNaN(lat)) return null
    const rings = await fetchExteriorRingsForUser(admin, orgId, userId)
    return rings.length > 0 && leadLngLatInRings(lng, lat, rings) ? out : null
  }
  const people = new Set<string>([userId])
  const groupCol = visibility === 'team' ? 'team_id' : visibility === 'region' ? 'region_id' : null
  const groupId = groupCol === 'team_id' ? viewer.team_id : groupCol === 'region_id' ? viewer.region_id : null
  if (groupCol && groupId) {
    const { data, error } = await db.from('users').select('id').eq(groupCol, groupId)
    if (error) return null
    for (const u of (data ?? []) as Array<{ id: string }>) people.add(u.id)
  }
  const holders = [pin.owner_user_id, pin.pin_attributed_user_id].filter((v): v is string => !!v)
  return holders.some((h) => people.has(h)) ? out : null
}
