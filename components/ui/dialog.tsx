'use client'

import * as React from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'

import { cn } from '@/lib/cn'

export const Dialog = DialogPrimitive.Root
export const DialogTrigger = DialogPrimitive.Trigger
export const DialogClose = DialogPrimitive.Close

/**
 * A centered dialog on desktop and a bottom sheet on a phone (full width, rounded top, safe-area padding,
 * scrolls inside itself) — the same component, so no screen needs a separate mobile modal.
 */
export const DialogContent = React.forwardRef<
  HTMLDivElement,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    title: string
    description?: string
    /** A visible Close button beside the title. Required for full-screen sheets, which have no backdrop to tap. */
    showClose?: boolean
    /** Extra classes for the title (e.g. a larger heading). Merged over the kit's title style. */
    titleClassName?: string
  }
>(({ className, children, title, description, showClose = false, titleClassName, onEscapeKeyDown, ...props }, ref) => (
  <DialogPrimitive.Portal>
    <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50" />
    <DialogPrimitive.Content
      ref={ref}
      className={cn(
        'fixed z-50 flex max-h-[90dvh] flex-col gap-3 overflow-y-auto bg-surface p-5 text-ink shadow-xl',
        'inset-x-0 bottom-0 rounded-t-2xl pb-[calc(1.25rem+env(safe-area-inset-bottom))]',
        'sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:max-w-lg sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-ui sm:pb-5',
        className
      )}
      onEscapeKeyDown={(e) => {
        onEscapeKeyDown?.(e)
        // Escape closes an open address suggestion list (AddressAutocomplete marks its input) first, not the whole dialog.
        const t = e.target as HTMLElement | null
        if (t?.hasAttribute?.('data-suggest-open')) e.preventDefault()
      }}
      {...props}
    >
      {showClose ? (
        <div className="flex items-center justify-between gap-3">
          <DialogPrimitive.Title className={cn('min-w-0 break-words text-ui-lg font-semibold', titleClassName)}>{title}</DialogPrimitive.Title>
          <DialogPrimitive.Close className="inline-flex shrink-0 min-h-tap min-w-tap items-center justify-center gap-1 rounded-ui border border-gray-400 bg-white px-3 text-ui-base font-semibold text-ink">
            {/* The × as big as the word beside it. */}
            <svg aria-hidden="true" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" />
            </svg>
            Close
          </DialogPrimitive.Close>
        </div>
      ) : (
        <DialogPrimitive.Title className={cn('text-ui-lg font-semibold', titleClassName)}>{title}</DialogPrimitive.Title>
      )}
      {description ? (
        <DialogPrimitive.Description className="text-ui-base text-ink-muted">{description}</DialogPrimitive.Description>
      ) : (
        <DialogPrimitive.Description className="sr-only">{title}</DialogPrimitive.Description>
      )}
      {children}
    </DialogPrimitive.Content>
  </DialogPrimitive.Portal>
))
DialogContent.displayName = 'DialogContent'

export function DialogFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)} {...props} />
}
