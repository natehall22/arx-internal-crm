/**
 * Every line the computed roof materials list (`buildMaterialsOrderList`, lib/materials-order-list.ts) can produce, by key, with the
 * label it prints. The price book's "Replaces this order line" choice offers exactly these and the server accepts only these.
 * A test keeps this list equal to what the builder emits. Client-safe, no imports.
 */
export const COMPUTED_ORDER_LINES = [
  { key: 'field_shingles', label: 'Field shingles' }, // roofing-ok: this list exists only for companies priced by the roof
  { key: 'starter', label: 'Starter strip' },
  { key: 'hip_ridge_cap', label: 'Hip & ridge cap' },
  { key: 'ridge_vent', label: 'Ridge vent' },
  { key: 'underlayment', label: 'Underlayment (synthetic)' },
  { key: 'coil_nails', label: 'Roofing nails (coil)' }, // roofing-ok: this list exists only for companies priced by the roof
  { key: 'cap_nails', label: 'Button cap nails' },
  { key: 'ice_water_low_slope', label: 'Ice & water shield (low slope)' },
  { key: 'ice_water_valleys', label: 'Ice & water shield (valleys)' },
  { key: 'drip_edge', label: 'Drip edge' },
  { key: 'step_flashing', label: 'Step flashing' },
  { key: 'wall_flashing', label: 'Wall / apron flashing' },
  { key: 'pipe_boots', label: 'Pipe boots' },
] as const

export type ComputedOrderLineKey = (typeof COMPUTED_ORDER_LINES)[number]['key']

export function isComputedOrderLineKey(v: unknown): v is ComputedOrderLineKey {
  return typeof v === 'string' && COMPUTED_ORDER_LINES.some((l) => l.key === v)
}

/**
 * Where "this add-on replaces that computed line" is stored: orgs.settings.materialsOrder, one flat key per price book item
 * (`replaces:<price book item id>` → computed key), so each item is set or cleared on its own through merge_org_settings with no
 * read-modify-write of a shared map. No new column (owner decision 2026-12-09).
 */
export const ADD_ON_REPLACES_PREFIX = 'replaces:'

/** price book item id → computed key, from orgs.settings.materialsOrder. Unknown keys and malformed entries are dropped. */
export function readAddOnReplaces(materialsOrder: Record<string, unknown>): Record<string, ComputedOrderLineKey> {
  const out: Record<string, ComputedOrderLineKey> = {}
  for (const [k, v] of Object.entries(materialsOrder)) {
    if (!k.startsWith(ADD_ON_REPLACES_PREFIX)) continue
    const id = k.slice(ADD_ON_REPLACES_PREFIX.length)
    if (id && isComputedOrderLineKey(v)) out[id] = v
  }
  return out
}
