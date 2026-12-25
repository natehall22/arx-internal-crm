import { geocodeAddress } from '@/lib/lead-map-pin'
import { propertyAddressKey } from '@/lib/service-plans'

type Coord = number | string | null | undefined
export type PinnedPlace = { address_text?: string | null; lat?: Coord; lng?: Coord }
export type Pin = { lat: number; lng: number }

function pinOf(p: PinnedPlace | null | undefined): Pin | null {
  // null / '' are "no pin" (Number(null) is 0, a point in the ocean).
  const n = (v: Coord) => (v === null || v === undefined || v === '' ? NaN : Number(v))
  const lat = n(p?.lat)
  const lng = n(p?.lng)
  // 0,0 is what an empty value was once saved as: no house is there.
  return Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0) ? { lat, lng } : null
}

/** Both addresses are known and they are different houses. A blank one says nothing, so it is not "different". */
export function isAnotherHouse(deal: PinnedPlace, lead: PinnedPlace | null | undefined): boolean {
  const a = propertyAddressKey(deal.address_text)
  const b = propertyAddressKey(lead?.address_text)
  return !!a && !!b && a !== b
}

/** The deal's stored pin, or null when it has none or it is really its lead's: a deal at 612 must not open on the lead's 608. */
export function dealOwnPin(deal: PinnedPlace, lead: PinnedPlace | null | undefined): Pin | null {
  const own = pinOf(deal)
  const leads = pinOf(lead)
  if (own && leads && own.lat === leads.lat && own.lng === leads.lng && isAnotherHouse(deal, lead)) return null
  return own
}

/** The pin for a deal at this address: the lead's only when it is the lead's house, else looked up. Not found, or only partly matched = no pin, never a neighbour's. */
export async function findDealPin(address: string | null | undefined, lead: PinnedPlace | null | undefined, timeoutMs = 8000): Promise<Pin | null> {
  const key = propertyAddressKey(address)
  if (!key) return null
  const leads = pinOf(lead)
  if (leads && key === propertyAddressKey(lead?.address_text)) return leads
  const hit = await geocodeAddress(String(address), { timeoutMs })
  return hit && !hit.partial ? { lat: hit.lat, lng: hit.lng } : null
}

/** How long a sale waits for a lookup before going on without a pin. */
export const SALE_PIN_TIMEOUT_MS = 2500

/** The pin a sold deal's project copies: the deal's own, and a borrowed one looked up again (or left empty). Never throws. */
export async function soldDealPin(deal: PinnedPlace, lead: PinnedPlace | null | undefined): Promise<Pin | null> {
  const own = dealOwnPin(deal, lead)
  if (own || !pinOf(deal)) return own
  return findDealPin(deal.address_text, lead, SALE_PIN_TIMEOUT_MS).catch(() => null)
}
