import { stripCountry } from '@/lib/places-address'

/** An address as two lines: the street, then the town. It wraps between words only, and neither line is cut off. */
export function AddressLines({ value, empty = '—' }: { value: string | null | undefined; empty?: string }) {
  const text = value ? stripCountry(value.trim()) : ''
  if (!text) return <>{empty}</>
  const at = text.indexOf(',')
  if (at < 0) return <>{text}</>
  return (
    <>
      <span className="block">{text.slice(0, at)}</span>
      <span className="block">{text.slice(at + 1).trim()}</span>
    </>
  )
}
