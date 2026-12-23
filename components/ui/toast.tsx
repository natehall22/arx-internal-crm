'use client'

import { Toaster as Sonner, toast as sonnerToast } from 'sonner'

/**
 * Replaces window.alert(). `toast('Saved')`, `toast.error('Could not save')`.
 * Errors stay up until dismissed (the same message shows once); everything else clears itself.
 */
export const toast = Object.assign((message: unknown) => sonnerToast(String(message ?? '')), {
  success: (message: unknown) => sonnerToast.success(String(message ?? '')),
  error: (message: unknown) => sonnerToast.error(String(message ?? ''), { id: `err:${String(message ?? '')}`, duration: Infinity, closeButton: true }),
  /** A change that can be taken back: an Undo button for `ms` (default 10 s). Returns the toast id (dismiss it when undone another way). */
  undo: (message: unknown, onUndo: () => void, ms = 10_000, also?: { label: string; onClick: () => void }) =>
    sonnerToast(String(message ?? ''), { duration: ms, action: { label: 'Undo', onClick: onUndo }, ...(also ? { cancel: { label: also.label, onClick: also.onClick } } : {}) }),
  /** A short message with one button. */
  action: (message: unknown, label: string, onClick: () => void, ms = 10_000) => sonnerToast(String(message ?? ''), { duration: ms, action: { label, onClick } }),
  dismiss: (id?: string | number) => sonnerToast.dismiss(id),
})

export function Toaster() {
  return (
    <Sonner
      position="top-center"
      offset="calc(0.75rem + env(safe-area-inset-top))"
      // Undo / action buttons meet the 44px tap target on phones (sonner draws them 24px tall).
      toastOptions={{ classNames: { toast: '!text-ui-sm !text-ink !bg-surface !border-surface-line', actionButton: '!min-h-tap !px-3', cancelButton: '!min-h-tap !px-3 !text-ink' } }}
    />
  )
}
