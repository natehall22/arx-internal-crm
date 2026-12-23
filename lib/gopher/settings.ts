/**
 * The Gopher's thresholds (pure, client-safe). One row per number: what an owner sees, its default and its limits. Stored per key at
 * `orgs.settings.gopher`, written ONLY by PATCH /api/admin/gopher (owners, mergeOrgSettings path ['gopher']). Nothing stored = the default.
 */
export const GOPHER_SETTINGS_KEY = 'gopher'

export const GOPHER_SETTING_DEFS = {
  recentDays: { label: 'Recent work: last (days)', def: 14, min: 7, max: 60 },
  minHomes: { label: 'Fewest homes in the area', def: 5, min: 3, max: 200 },
  minSharePct: { label: 'Share of recent homes (%)', def: 30, min: 10, max: 100 },
  quietDays: { label: 'Same area again after (days)', def: 60, min: 14, max: 365 },
  radiusMiles: { label: 'Area size, from the middle (miles)', def: 1, min: 0.25, max: 10 },
  baselineWeeks: { label: 'Compare with the weeks before', def: 10, min: 4, max: 26 },
  surgeTimes: { label: 'New surge: times the normal share', def: 2, min: 1.1, max: 10 },
  minMappedPct: { label: 'Homes that need a map location (%)', def: 70, min: 50, max: 100 },
  knockedDoors: { label: 'Already knocked: doors in the area', def: 30, min: 1, max: 5000 },
  knockDays: { label: 'Already knocked: in the last (days)', def: 60, min: 7, max: 365 },
} as const

export type GopherSettingKey = keyof typeof GOPHER_SETTING_DEFS
export type GopherSettings = Record<GopherSettingKey, number>
export const GOPHER_SETTING_KEYS = Object.keys(GOPHER_SETTING_DEFS) as GopherSettingKey[]

const inRange = (k: GopherSettingKey, v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= GOPHER_SETTING_DEFS[k].min && v <= GOPHER_SETTING_DEFS[k].max

/** The company's numbers: a stored value inside its limits wins, anything else is the default. */
export function readGopherSettings(stored: unknown): GopherSettings {
  const s = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>
  return Object.fromEntries(GOPHER_SETTING_KEYS.map((k) => [k, inRange(k, s[k]) ? s[k] : GOPHER_SETTING_DEFS[k].def])) as GopherSettings
}

/** A PATCH body `{ gopher: { minHomes: 8 } }` → the keys to merge, or why not. */
export function parseGopherPatch(body: unknown): { set: Partial<GopherSettings> } | { error: string } {
  const b = (body && typeof body === 'object' ? (body as Record<string, unknown>).gopher : null) as Record<string, unknown> | null
  if (!b || typeof b !== 'object') return { error: 'Nothing to save' }
  const set: Partial<GopherSettings> = {}
  for (const k of GOPHER_SETTING_KEYS) {
    if (b[k] === undefined) continue
    const d = GOPHER_SETTING_DEFS[k]
    if (!inRange(k, b[k])) return { error: `${d.label}: enter a number from ${d.min} to ${d.max}` }
    set[k] = b[k] as number
  }
  return Object.keys(set).length ? { set } : { error: 'Nothing to save' }
}
