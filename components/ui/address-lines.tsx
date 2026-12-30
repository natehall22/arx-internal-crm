import { Fragment } from 'react'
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

/** An email may wrap before "@" or a dot, never in the middle of a word. */
export const wrappingEmail = (email: string) => email.split(/(?=[@.])/).map((part, i) => <Fragment key={i}>{i ? <wbr /> : null}{part}</Fragment>)
