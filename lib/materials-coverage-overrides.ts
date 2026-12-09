import {
  CAP_LF_PER_BUNDLE,
  ICE_WATER_LF_PER_ROLL,
  ICE_WATER_SQFT_PER_ROLL,
  RIDGE_VENT_END_SETBACK_FT,
  RIDGE_VENT_LF_PER_PIECE,
  STARTER_LF_PER_BUNDLE,
  UNDERLAYMENT_SQ_PER_ROLL,
} from '@/lib/roof-shingle-constants'
import { readAddOnReplaces, type ComputedOrderLineKey } from '@/lib/materials-order-lines'

/** Nullable org-level coverage overrides (NULL column = use lib defaults). */
export type OrgMaterialsCoverageRow = {
  starter_lf_per_bundle?: number | null
  cap_lf_per_bundle?: number | null
  underlayment_sq_per_roll?: number | null
  ridge_vent_lf_per_piece?: number | null
  ridge_vent_end_setback_ft?: number | null
  ice_water_lf_per_roll?: number | null
  /** orgs.settings; `materialsOrder` holds the nail box rates and the add-on replaces map (written at path ['materialsOrder']). */
  settings?: unknown
}

/** Squares one box of coil roofing nails / button cap nails covers (company defaults, Nathan 2026-12-09). */
export const COIL_NAIL_SQ_PER_BOX = 20
export const CAP_NAIL_SQ_PER_BOX = 15
export const MATERIALS_ORDER_SETTINGS_KEY = 'materialsOrder'

export type MaterialsCoverageOverrides = {
  starterLfPerBundle: number
  capLfPerBundle: number
  capLfPerSquare: number
  underlaymentSqPerRoll: number
  ridgeVentLfPerPiece: number
  ridgeVentEndSetbackFt: number
  iceWaterLfPerRoll: number
  iceWaterSqftPerRoll: number
  coilNailSqPerBox: number
  capNailSqPerBox: number
  /** Price book item id → the computed line its sold add-on replaces (lib/materials-order-lines.ts; settings.materialsOrder). */
  addOnReplaces: Record<string, ComputedOrderLineKey>
}

function positiveOrDefault(value: number | null | undefined, fallback: number): number {
  if (value == null || !Number.isFinite(Number(value))) return fallback
  const n = Number(value)
  return n > 0 ? n : fallback
}

function materialsOrderSettings(settings: unknown): Record<string, unknown> & { coilNailSqPerBox?: unknown; capNailSqPerBox?: unknown } {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return {}
  const v = (settings as Record<string, unknown>)[MATERIALS_ORDER_SETTINGS_KEY]
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

export function resolveMaterialsCoverageOverrides(
  row?: OrgMaterialsCoverageRow | null
): MaterialsCoverageOverrides {
  const capLfPerBundle = positiveOrDefault(row?.cap_lf_per_bundle, CAP_LF_PER_BUNDLE)
  const order = materialsOrderSettings(row?.settings)
  return {
    starterLfPerBundle: positiveOrDefault(row?.starter_lf_per_bundle, STARTER_LF_PER_BUNDLE),
    capLfPerBundle,
    capLfPerSquare: capLfPerBundle * 4,
    underlaymentSqPerRoll: positiveOrDefault(row?.underlayment_sq_per_roll, UNDERLAYMENT_SQ_PER_ROLL),
    ridgeVentLfPerPiece: positiveOrDefault(row?.ridge_vent_lf_per_piece, RIDGE_VENT_LF_PER_PIECE),
    ridgeVentEndSetbackFt: positiveOrDefault(row?.ridge_vent_end_setback_ft, RIDGE_VENT_END_SETBACK_FT),
    iceWaterLfPerRoll: positiveOrDefault(row?.ice_water_lf_per_roll, ICE_WATER_LF_PER_ROLL),
    iceWaterSqftPerRoll: ICE_WATER_SQFT_PER_ROLL,
    coilNailSqPerBox: positiveOrDefault(order.coilNailSqPerBox as number | null | undefined, COIL_NAIL_SQ_PER_BOX),
    capNailSqPerBox: positiveOrDefault(order.capNailSqPerBox as number | null | undefined, CAP_NAIL_SQ_PER_BOX),
    addOnReplaces: readAddOnReplaces(order),
  }
}

const NAIL_FIELDS = ['coilNailSqPerBox', 'capNailSqPerBox'] as const
const NAIL_MIN_SQ_PER_BOX = 1
const NAIL_MAX_SQ_PER_BOX = 1000

/**
 * The nail box rates from the settings card body. Blank = back to the default (key removed);
 * anything that is not a number from 1 to 1000 is refused, never silently dropped.
 */
export function parseMaterialsOrderPatch(
  body: Record<string, unknown>
): { ok: true; set: Record<string, number>; remove: string[] } | { ok: false; error: string } {
  const set: Record<string, number> = {}
  const remove: string[] = []
  for (const key of NAIL_FIELDS) {
    const raw = body[key]
    if (raw === undefined) continue
    if (raw == null || String(raw).trim() === '') {
      remove.push(key)
      continue
    }
    const n = Number(raw)
    if (!Number.isFinite(n) || n < NAIL_MIN_SQ_PER_BOX || n > NAIL_MAX_SQ_PER_BOX) {
      return { ok: false, error: 'Enter a number from 1 to 1000' }
    }
    set[key] = n
  }
  return { ok: true, set, remove }
}
