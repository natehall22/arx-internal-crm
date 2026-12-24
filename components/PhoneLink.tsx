import { Phone } from 'lucide-react'

import { ACTION_COLORS } from '@/lib/action-colors'
import { formatPhone, telHref } from '@/lib/format'

/** Link classes that let a desktop user drag-select the text: links are draggable by default, so Chrome starts a link drag instead of a selection. Shared by PhoneLink and EmailLink. */
export const SELECTABLE_LINK = 'select-text'

/**
 * A phone number as people read it, (704) 903-8092, and tap-to-call on a phone.
 * The one component for any phone on screen; formatting lives in lib/format.ts. Prints "—" (or `empty`) when there is no number.
 * `draggable={false}` + `select-text` keep the text drag-selectable (copyable) on desktop; a tap still dials.
 */
export default function PhoneLink({ value, className, empty = '—' }: { value: string | null | undefined; className?: string; empty?: string }) {
  const href = telHref(value)
  if (!value || !href) return <>{value ? formatPhone(value) : empty}</>
  return (
    <a href={href} draggable={false} className={`${SELECTABLE_LINK} ${className ?? 'inline-flex min-h-tap items-center text-brand-800 underline-offset-2 hover:underline'}`}>
      {formatPhone(value)}
    </a>
  )
}

/** The one-tap Call icon on a list row (44px, named for the person it calls). Nothing without a dialable number. */
export function CallButton({ value, name }: { value: string | null | undefined; name: string | null | undefined }) {
  const href = telHref(value)
  if (!href) return null
  return (
    <a href={href} draggable={false} aria-label={`Call ${name || formatPhone(value!)}`} title={`Call ${formatPhone(value!)}`} className={`inline-flex h-11 w-11 items-center justify-center rounded-ui ${ACTION_COLORS.call}`}>
      <Phone aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />
    </a>
  )
}
