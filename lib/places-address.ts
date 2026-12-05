/**
 * Pure: a Google Places result -> the pieces an address form stores. No browser, no Google script (so it is unit tested).
 * Reads both shapes Google returns: Places API (New) components `{ longText, shortText, types }` and the legacy
 * `{ long_name, short_name, types }`. Anything Google did not return stays '' (blank is not a guess).
 */

export type PlaceComponent = {
  types?: string[]
  longText?: string
  shortText?: string
  long_name?: string
  short_name?: string
}

export type PlaceAddress = {
  /** Street line: "123 Main St". Just the road when the place has no number (a new lot), never a made-up number. */
  street: string
  /** Apartment / suite / unit text exactly as Google names it ("Unit 4", "#B"), '' when none. */
  unit: string
  city: string
  /** Two-letter state code when Google gives one. */
  state: string
  /** Five-digit ZIP only; the +4 is in `zip4`. */
  zip: string
  zip4: string
  /** One line the way Google writes it, without the trailing ", USA". */
  formatted: string
  lat: number | null
  lng: number | null
}

function find(components: PlaceComponent[], ...types: string[]): PlaceComponent | undefined {
  for (const t of types) {
    const hit = components.find((c) => Array.isArray(c.types) && c.types.includes(t))
    if (hit) return hit
  }
  return undefined
}
const long = (c?: PlaceComponent) => String(c?.longText ?? c?.long_name ?? '').trim()
const short = (c?: PlaceComponent) => String(c?.shortText ?? c?.short_name ?? '').trim()

/** "Unit 4" for a bare "4"; "Apt 2B" / "#B" are kept as Google wrote them. */
export function unitLabel(raw: string): string {
  const t = raw.trim()
  if (!t) return ''
  if (/^[#]/.test(t) || /^[A-Za-z]{2,}\b/.test(t)) return t
  return `Unit ${t}`
}

export function stripCountry(formatted: string): string {
  return formatted.replace(/,\s*(USA|United States(?: of America)?)\s*$/i, '').trim()
}

export function parsePlaceAddress(
  components: PlaceComponent[] | null | undefined,
  opts: { formattedAddress?: string | null; location?: { lat: number; lng: number } | null } = {}
): PlaceAddress {
  const cs = Array.isArray(components) ? components : []
  const number = long(find(cs, 'street_number'))
  const route = long(find(cs, 'route'))
  const premise = long(find(cs, 'premise'))
  const street = [number, route].filter(Boolean).join(' ') || premise
  const zip5 = long(find(cs, 'postal_code')).slice(0, 5)
  const suffix = long(find(cs, 'postal_code_suffix'))
  const lat = opts.location && Number.isFinite(opts.location.lat) ? opts.location.lat : null
  const lng = opts.location && Number.isFinite(opts.location.lng) ? opts.location.lng : null
  return {
    street,
    unit: unitLabel(long(find(cs, 'subpremise'))),
    city: long(find(cs, 'locality', 'postal_town', 'sublocality_level_1', 'sublocality', 'administrative_area_level_3', 'neighborhood')),
    state: short(find(cs, 'administrative_area_level_1')),
    zip: /^\d{5}$/.test(zip5) ? zip5 : '',
    zip4: /^\d{4}$/.test(suffix) && /^\d{5}$/.test(zip5) ? suffix : '',
    formatted: stripCountry(String(opts.formattedAddress ?? '')),
    lat: lat !== null && lng !== null ? lat : null,
    lng: lat !== null && lng !== null ? lng : null,
  }
}

/** The one line for a form that has a single address field: Google's own text, else built from the parts. */
export function singleLine(p: PlaceAddress): string {
  if (p.formatted) return p.formatted
  const line1 = [p.street, p.unit].filter(Boolean).join(' ')
  const tail = [p.state, p.zip].filter(Boolean).join(' ')
  return [line1, p.city, tail].filter(Boolean).join(', ')
}

const STATE_CODE = 'a[lkzr]|c[aot]|d[ce]|f[l]|g[a]|h[i]|i[adln]|k[sy]|l[a]|m[adeinost]|n[cdehjmvy]|o[hkr]|p[a]|r[i]|s[cd]|t[nx]|u[t]|v[ait]|w[aivy]'
const ZIP_AFTER = new RegExp(`(?:,\\s*|\\b(?:${STATE_CODE})\\s+)(\\d{5})(?:-\\d{4})?\\s*$`, 'i')

const UNIT_TAIL = /[\s,]+((?:apt|apartment|unit|suite|ste|bldg|building|fl|floor|rm|room)\.?\s*[\w-]+|#\s*[\w-]+)\s*$/i

/** A unit the person typed at the end of the street text ("12 Oak Ln Apt 4", "12 Oak Ln #B"), with the street left without it. */
export function splitTypedUnit(typed: string): { street: string; unit: string } {
  const m = typed.match(UNIT_TAIL)
  if (!m || m.index === undefined) return { street: typed.trim(), unit: '' }
  return { street: typed.slice(0, m.index).trim(), unit: m[1].trim() }
}

/**
 * What a pick may put in the street box without losing what was typed: the pick's street, but a house number the person typed
 * stays when Google's suggestion is the road alone (new lots), and a typed unit stays when the pick has none. Pure.
 */
export function keepTyped(typed: string, p: PlaceAddress): { street: string; unit: string; zip: string } {
  const t = splitTypedUnit(typed)
  let street = p.street
  const num = t.street.match(/^(\d+[A-Za-z]?(?:-\d+)?)\s+\S/)
  if (num && street && !/^\d/.test(street)) street = `${num[1]} ${street}`
  if (!street) street = t.street
  // A ZIP only after a comma or a two-letter state, so a lone 5-digit house number is never taken for one.
  const typedZip = typed.match(ZIP_AFTER)
  return { street, unit: p.unit || t.unit, zip: p.zip || (typedZip ? typedZip[1] : '') }
}
