import * as React from 'react'

import { cn } from '@/lib/cn'

/** The one box style. For a control that draws its own input (the address box). */
export const inputClass =
  'min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 py-2 text-ui-base text-ink placeholder:text-ink-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300 aria-[invalid=true]:border-danger'

type InputProps = React.InputHTMLAttributes<HTMLInputElement> & {
  /** Shows a 44px clear (×) button inside the box while it has a value. Controlled inputs only. */
  onClear?: () => void
  /** A decorative icon inside the left edge (e.g. a magnifier). */
  icon?: React.ReactNode
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(({ className, onClear, icon, ...p }, ref) => {
  if (!onClear && !icon) return <input ref={ref} className={cn(inputClass, className)} {...p} />
  return (
    <div className="relative w-full">
      <input ref={ref} className={cn(inputClass, icon && 'pl-10', onClear && '[&::-webkit-search-cancel-button]:hidden', onClear && p.value && 'pr-11', className)}
        {...p}
        onKeyDown={(e) => {
          p.onKeyDown?.(e)
          // Not every browser clears a search box on Escape by itself.
          if (onClear && p.value && e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation() // only when it clears: a second Esc still closes a surrounding dialog
            onClear()
          }
        }}
      />
      {onClear && p.value ? (
        <button
          type="button"
          aria-label="Clear search"
          onClick={(e) => {
            ;(e.currentTarget.previousElementSibling as HTMLInputElement | null)?.focus()
            onClear()
          }}
          className="absolute inset-y-0 right-0 flex min-h-tap w-11 items-center justify-center rounded-ui text-xl leading-none text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          ×
        </button>
      ) : null}
      {/* After the button, so the input stays the button's previous sibling. */}
      {icon ? <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-ink">{icon}</span> : null}
    </div>
  )
})
Input.displayName = 'Input'

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...p }, ref) => (
  <textarea ref={ref} className={cn(inputClass, 'min-h-[6rem]', className)} {...p} />
))
Textarea.displayName = 'Textarea'

export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(({ className, ...p }, ref) => (
  <select ref={ref} className={cn(inputClass, className)} {...p} />
))
Select.displayName = 'Select'

/** Label + control + optional hint/error, wired together (htmlFor / aria-describedby) so a screen reader announces them. */
export function Field({ label, hint, error, children, className }: { label: string; hint?: string; error?: string | null; children: (props: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => React.ReactNode; className?: string }) {
  const id = React.useId()
  const describedBy = error || hint ? `${id}-desc` : undefined
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="field-label text-ui-sm font-semibold text-ink">{label}</label>
      {children({ id, 'aria-describedby': describedBy, 'aria-invalid': error ? true : undefined })}
      {error || hint ? (
        <p id={describedBy} className={cn('text-ui-sm', error ? 'text-danger' : 'text-ink-muted')}>{error ?? hint}</p>
      ) : null}
    </div>
  )
}

/** A "%" inside the right edge of a rate box. Give the box inside `pr-14` so the number never runs under it. */
export function PercentBox({ children, className, show = true }: { children: React.ReactNode; className?: string; show?: boolean }) {
  return (
    <span className={cn('relative block', className)}>
      {children}
      {show ? <span aria-hidden="true" className="pointer-events-none absolute right-3 sm:right-8 top-1/2 -translate-y-1/2 text-base text-ink">%</span> : null}
    </span>
  )
}
