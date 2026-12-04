import { mailtoHref } from '@/lib/format'
import { SELECTABLE_LINK } from '@/components/PhoneLink'

/**
 * An email address, tap to write. The one component for any email shown as a link on a staff screen (PhoneLink's twin);
 * validation lives in lib/format.ts. Prints plain text when it is not a usable address, "—" (or `empty`) when blank.
 * `draggable={false}` + `select-text` keep the address drag-selectable (copyable) on desktop.
 */
export default function EmailLink({ value, className, empty = '—' }: { value: string | null | undefined; className?: string; empty?: string }) {
  const href = mailtoHref(value)
  if (!value || !href) return <>{value?.trim() ? value : empty}</>
  return (
    <a href={href} draggable={false} className={`${SELECTABLE_LINK} ${className ?? 'inline-flex min-h-tap items-center break-all text-brand-800 underline-offset-2 hover:underline'}`}>
      {value.trim()}
    </a>
  )
}
