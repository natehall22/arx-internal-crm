/**
 * Which lidar "Load roof" a measure-tool request gets: v1 (the original) or v2 (owner decision 2026-12-02: v2 for
 * everyone). Pure, client-safe. Three switches, all able to go BACK to v1, none able to force v2 past another:
 *   1. env ROOF_MEASURE_LIDAR_V2=false  — emergency kill switch, everyone on v1 (lib/roof-measure-flags.ts);
 *   2. company: `orgs.settings.roofMeasure.lidarV2 === false` — an owner put the company back on v1
 *      (written ONLY at path ['roofMeasure'] by /api/admin/roof-measure, super admins);
 *   3. one load: the rep tapped "Use old Load roof" (request body `lidarVersion: 'v1'`).
 * Nothing saved = v2. The Instant Estimate never comes here (it always measures with v1).
 */
export const ROOF_MEASURE_SETTINGS_KEY = 'roofMeasure'

export type RoofMeasureSettings = { lidarV2: boolean }
export type LidarVersion = 'v1' | 'v2'

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

/** From `orgs.settings`. Only an explicit false turns v2 off for the company. */
export function readRoofMeasureSettings(settings: unknown): RoofMeasureSettings {
  const rm = asObject(asObject(settings)[ROOF_MEASURE_SETTINGS_KEY])
  return { lidarV2: rm.lidarV2 !== false }
}

/** The one rule. `companyV2` null = the company setting could not be read: v1 (the known path), never a guess. */
export function resolveLidarVersion(input: { envV2: boolean; companyV2: boolean | null; requested?: unknown }): LidarVersion {
  if (!input.envV2) return 'v1'
  if (input.companyV2 !== true) return 'v1'
  if (input.requested === 'v1') return 'v1'
  return 'v2'
}
