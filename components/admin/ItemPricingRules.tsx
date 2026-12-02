'use client'

import { describeQuantityBreaks, readKitComponents, readQuantityBreaks, readSmallOrder, unitLabel } from '@/lib/price-list'

/**
 * The price book item editor's "Pricing rules" box (lib/price-list.ts is where every rule is read; migration 202612030010).
 * Quantity breaks, a small-order charge and how much one unit covers are what a rep sees on the quote; crew hours and kit parts are
 * cost-side, shown only to people with reports:financials. Nothing here is saved unless the person changed it.
 */
export type RulesForm = {
  breaks: Array<{ minQty: string; price: string }>
  smallBelow: string
  smallPrice: string
  smallLabel: string
  coverage: string
  hours: string
  kit: Array<{ itemId: string; qty: string }>
}

export const emptyRules = (): RulesForm => ({ breaks: [], smallBelow: '', smallPrice: '', smallLabel: '', coverage: '', hours: '', kit: [] })

const text = (v: unknown) => (v == null ? '' : String(v))

/** The editor's starting values from a stored item (a column the database or the person's access does not give reads as blank). */
export function rulesFromItem(item: Record<string, unknown> | null | undefined): RulesForm {
  if (!item) return emptyRules()
  const small = readSmallOrder(item.small_order)
  return {
    breaks: readQuantityBreaks(item.quantity_breaks).map((b) => ({ minQty: String(b.minQty), price: String(b.price) })),
    smallBelow: small ? String(small.belowQty) : '',
    smallPrice: small ? String(small.price) : '',
    smallLabel: small && small.label !== 'Small order charge' ? small.label : '',
    coverage: text(item.coverage_sqft),
    hours: text(item.labor_hours_per_unit),
    kit: readKitComponents(item.components).map((c) => ({ itemId: c.itemId, qty: String(c.qty) })),
  }
}

/** What to send: every rule the person can see, as the server's shape; blank = clear it. Cost-side keys only when `canSeeCosts`. */
export function rulesPayload(r: RulesForm, canSeeCosts: boolean, hasSizes = false): Record<string, unknown> {
  // An item with sizes has no quantity breaks (the server refuses both): sizes win and the breaks are cleared.
  const breaks = hasSizes ? [] : r.breaks.filter((b) => b.minQty.trim() || b.price.trim())
  const smallEmpty = !r.smallBelow.trim() && !r.smallPrice.trim()
  return {
    quantity_breaks: breaks.map((b) => ({ minQty: b.minQty, price: b.price })),
    small_order: smallEmpty ? null : { belowQty: r.smallBelow, price: r.smallPrice, label: r.smallLabel },
    coverage_sqft: r.coverage.trim() || null,
    ...(canSeeCosts ? { labor_hours_per_unit: r.hours.trim() || null, components: r.kit.filter((c) => c.itemId).map((c) => ({ itemId: c.itemId, qty: c.qty })) } : {}),
  }
}

const field = 'min-h-[44px] px-3 border border-gray-300 rounded-lg text-base text-gray-900'
const ghost = 'min-h-[44px] px-4 border border-gray-300 rounded-lg text-sm font-medium text-gray-900 hover:bg-gray-50'

export default function ItemPricingRules({
  value,
  onChange,
  unit,
  hasSizes,
  canSeeCosts,
  kitChoices,
}: {
  value: RulesForm
  onChange: (next: RulesForm) => void
  unit: string
  hasSizes: boolean
  canSeeCosts: boolean
  /** Items a kit may hold (this list's items other than the one being edited). */
  kitChoices: Array<{ id: string; name: string }>
}) {
  const per = unitLabel(unit || 'each')
  const set = (patch: Partial<RulesForm>) => onChange({ ...value, ...patch })
  const preview = readQuantityBreaks(value.breaks.map((b) => ({ minQty: Number(b.minQty), price: b.price })))
  return (
    <div className="p-4 border border-gray-200 rounded-lg space-y-5" data-testid="item-pricing-rules">
      <div>
        <p className="text-sm font-medium text-gray-900">Pricing rules (optional)</p>
        <p className="text-xs text-gray-600">Reps see these on the quote. Leave blank to price at the one price above.</p>
      </div>

      <div>
        <p className="text-sm font-medium text-gray-900">Quantity breaks</p>
        <p className="text-xs text-gray-600 mb-2">A lower price per {per} at higher quantities, e.g. 10+ at $195, 50+ at $180. The price above is used below the first break.</p>
        {hasSizes ? (
          <p className="text-sm text-gray-900">An item with sizes uses the size prices. Remove the sizes to use quantity breaks.</p>
        ) : (
          <>
            {value.breaks.map((b, idx) => (
              <div key={idx} className="flex items-center gap-2 mb-2">
                <input aria-label="From quantity" inputMode="decimal" value={b.minQty} placeholder="10" onChange={(e) => set({ breaks: value.breaks.map((x, i) => (i === idx ? { ...x, minQty: e.target.value } : x)) })} className={`${field} w-24`} />
                <span className="text-sm text-gray-900">+ at $</span>
                <input aria-label="Price at this quantity" inputMode="decimal" value={b.price} placeholder="195" onChange={(e) => set({ breaks: value.breaks.map((x, i) => (i === idx ? { ...x, price: e.target.value } : x)) })} className={`${field} w-28`} />
                <button type="button" aria-label="Remove quantity break" onClick={() => set({ breaks: value.breaks.filter((_, i) => i !== idx) })} className="min-h-[44px] min-w-[44px] text-red-600 text-xl">×</button>
              </div>
            ))}
            {value.breaks.length < 6 && (
              <button type="button" onClick={() => set({ breaks: [...value.breaks, { minQty: '', price: '' }] })} className={ghost}>+ Add a quantity break</button>
            )}
            {preview.length > 0 && <p className="text-xs text-gray-600 mt-2">Reps will see: {describeQuantityBreaks(preview, unit)}</p>}
          </>
        )}
      </div>

      <div>
        <p className="text-sm font-medium text-gray-900">Small order charge</p>
        <p className="text-xs text-gray-600 mb-2">One extra line on the quote (or on each lot) when the total is under a quantity, e.g. $75 when fewer than 10 {per}.</p>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs text-gray-700">Fewer than
            <input aria-label="Small order below quantity" inputMode="decimal" value={value.smallBelow} placeholder="10" onChange={(e) => set({ smallBelow: e.target.value })} className={`${field} w-full mt-1`} />
          </label>
          <label className="text-xs text-gray-700">Charge $
            <input aria-label="Small order charge amount" inputMode="decimal" value={value.smallPrice} placeholder="75" onChange={(e) => set({ smallPrice: e.target.value })} className={`${field} w-full mt-1`} />
          </label>
        </div>
        <label className="block text-xs text-gray-700 mt-2">Name on the quote (optional)
          <input aria-label="Small order name" maxLength={60} value={value.smallLabel} placeholder="Small order charge" onChange={(e) => set({ smallLabel: e.target.value })} className={`${field} w-full mt-1`} />
        </label>
      </div>

      <div>
        <p className="text-sm font-medium text-gray-900">Coverage</p>
        <p className="text-xs text-gray-600 mb-2">If one {per} covers a set area (sod: 475 sq ft), reps can type sq ft or use Measure yard and the quote works out how many {per} to order.</p>
        <label className="text-xs text-gray-700">Sq ft per {per}
          <input aria-label="Sq ft per unit" inputMode="decimal" value={value.coverage} placeholder="475" onChange={(e) => set({ coverage: e.target.value })} className={`${field} w-40 block mt-1`} />
        </label>
      </div>

      {canSeeCosts && (
        <>
          <div>
            <p className="text-sm font-medium text-gray-900">Crew hours</p>
            <label className="text-xs text-gray-700">Hours per {per}
              <input aria-label="Crew hours per unit" inputMode="decimal" value={value.hours} placeholder="0.5" onChange={(e) => set({ hours: e.target.value })} className={`${field} w-40 block mt-1`} />
            </label>
          </div>
          <div>
            <p className="text-sm font-medium text-gray-900">Kit parts</p>
            <p className="text-xs text-gray-600 mb-2">Make this item a kit: the customer sees this item&apos;s name and price; your costs add up from the parts.</p>
            {value.kit.map((c, idx) => (
              <div key={idx} className="flex items-center gap-2 mb-2">
                <select aria-label="Kit part" value={c.itemId} onChange={(e) => set({ kit: value.kit.map((x, i) => (i === idx ? { ...x, itemId: e.target.value } : x)) })} className={`${field} flex-1 min-w-0`}>
                  <option value="">Pick an item</option>
                  {kitChoices.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
                </select>
                <input aria-label="Quantity of this part" inputMode="decimal" value={c.qty} placeholder="1" onChange={(e) => set({ kit: value.kit.map((x, i) => (i === idx ? { ...x, qty: e.target.value } : x)) })} className={`${field} w-20`} />
                <button type="button" aria-label="Remove kit part" onClick={() => set({ kit: value.kit.filter((_, i) => i !== idx) })} className="min-h-[44px] min-w-[44px] text-red-600 text-xl">×</button>
              </div>
            ))}
            {value.kit.length < 20 && <button type="button" onClick={() => set({ kit: [...value.kit, { itemId: '', qty: '1' }] })} className={ghost}>+ Add a part</button>}
          </div>
        </>
      )}
    </div>
  )
}
