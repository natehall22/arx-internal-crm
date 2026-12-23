'use client'

import { Toaster as Sonner, toast as sonnerToast } from 'sonner'

/**
 * Replaces window.alert(). `toast('Saved')`, `toast.error('Could not save')`.
 * Errors stay up until dismissed (the same message shows once); everything else clears itself.
 */
const UNDO_CLASSES = {
  toast: 'sched-undo-toast !w-auto !max-w-[calc(100vw-1.5rem)] !gap-3 !px-4 !py-2 !shadow-lg',
  // One line from a tablet up; a 375px phone may use two rather than cut the job's name.
  title: '!line-clamp-2 !text-ui-base !font-semibold !leading-5 !text-ink sm:!line-clamp-none sm:!truncate sm:!whitespace-nowrap',
  content: '!min-w-0 !flex-1',
  actionButton: '!min-h-tap !rounded-ui !bg-gray-900 !px-4 !text-ui-base !font-bold !text-white',
  cancelButton: '!min-h-tap !rounded-ui !border !border-gray-900 !bg-white !px-3 !text-ui-base !font-semibold !text-gray-900',
}

/** Inline: the second button outlined (44px tall comes from the Toaster-wide classes). */
const UNDO_BUTTON_STYLES = { cancelButtonStyle: { border: '1px solid currentColor' } }

export const toast = Object.assign((message: unknown) => sonnerToast(String(message ?? '')), {
  success: (message: unknown) => sonnerToast.success(String(message ?? '')),
  error: (message: unknown) => sonnerToast.error(String(message ?? ''), { id: `err:${String(message ?? '')}`, duration: Infinity, closeButton: true }),
  /** A change that can be taken back: an Undo button for `ms` (default 10 s). Returns the toast id (dismiss it when undone another way). */
  // At the bottom (never over a board's day headers), one line of dark text, two readable 44px buttons (Undo solid, the other
  // outlined); sonner pauses it on hover.
  undo: (message: unknown, onUndo: () => void, ms = 8_000, also?: { label: string; onClick: () => void }) =>
    sonnerToast(String(message ?? ''), { duration: ms, position: 'bottom-center', classNames: UNDO_CLASSES, ...UNDO_BUTTON_STYLES, action: { label: 'Undo', onClick: onUndo }, ...(also ? { cancel: { label: also.label, onClick: also.onClick } } : {}) }),
  /** A short message with one button. */
  action: (message: unknown, label: string, onClick: () => void, ms = 10_000) => sonnerToast(String(message ?? ''), { duration: ms, position: 'bottom-center', classNames: UNDO_CLASSES, ...UNDO_BUTTON_STYLES, action: { label, onClick } }),
  dismiss: (id?: string | number) => sonnerToast.dismiss(id),
})

export function Toaster() {
  return (
    <Sonner
      position="top-center"
      // Stacked toasts are laid out in full, never shrunk behind the newest (a shrunk toast's buttons fall under 44px).
      expand
      offset="calc(0.75rem + env(safe-area-inset-top))"
      // Undo / action buttons meet the 44px tap target on phones (sonner draws them 24px tall).
      toastOptions={{ classNames: { toast: '!text-ui-sm !text-ink !bg-surface !border-surface-line', actionButton: '!min-h-tap !px-3', cancelButton: '!min-h-tap !px-3 !text-ink' } }}
    />
  )
}
