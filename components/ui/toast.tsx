'use client'

import { Toaster as Sonner, toast as sonnerToast } from 'sonner'

/**
 * Replaces window.alert(). `toast('Saved')`, `toast.error('Could not save')`.
 * Errors stay up until dismissed (the same message shows once); everything else clears itself.
 */
const UNDO_CLASSES = {
  toast: 'sched-undo-toast !w-full !max-w-[calc(100vw-1.5rem)] !gap-3 !px-4 !py-2 !shadow-lg',
  // Day · crew · job: wraps, never cut off.
  title: '!break-words !text-ui-base !font-semibold !leading-5 !text-ink',
  content: '!min-w-0 !flex-1',
  description: '!text-ink !opacity-100',
  actionButton: '!min-h-tap !rounded-ui !bg-gray-900 !px-4 !text-ui-base !font-bold !text-white',
  cancelButton: '!min-h-tap !rounded-ui !border !border-gray-900 !bg-white !px-3 !text-ui-base !font-semibold !text-gray-900',
}

/** Inline: the second button outlined (44px tall comes from the Toaster-wide classes). */
const UNDO_BUTTON_STYLES = { cancelButtonStyle: { border: '1px solid currentColor' } }

export const toast = Object.assign((message: unknown, opts?: { position: 'bottom-center' }) => sonnerToast(String(message ?? ''), opts), {
  success: (message: unknown) => sonnerToast.success(String(message ?? '')),
  error: (message: unknown) => sonnerToast.error(String(message ?? ''), { id: `err:${String(message ?? '')}`, duration: Infinity, closeButton: true }),
  /** A change that can be taken back: an Undo button for `ms` (default 10 s). Returns the toast id (dismiss it when undone another way). */
  // At the bottom (never over a board's day headers), one line of dark text, two readable 44px buttons (Undo solid, the other
  // outlined); sonner pauses it on hover.
  // `opts.note`: smaller lines under it, one each (warnings, "Best was Wed · Hernandez"; `danger` in red); `opts.extra`: one more outlined button under it
  // ("Let Pat know?"), so a move is always ONE toast (no second toast stacked behind it).
  undo: (message: unknown, onUndo: () => void, ms = 8_000, also?: { label: string; onClick: () => void }, opts: { note?: ReadonlyArray<{ text: string; danger?: boolean }> | null; extra?: { label: string; onClick: () => void } | null } = {}) =>
    sonnerToast(String(message ?? ''), {
      duration: ms,
      position: 'bottom-center',
      classNames: UNDO_CLASSES,
      ...UNDO_BUTTON_STYLES,
      action: { label: 'Undo', onClick: onUndo },
      ...(also ? { cancel: { label: also.label, onClick: also.onClick } } : {}),
      ...(opts.note || opts.extra
        ? {
            description: (
              <span data-undo-notes className="flex flex-wrap items-center gap-2 text-ui-sm text-ink">
                {opts.note?.map((n) => (
                  <span key={n.text} className={`w-full min-w-0 break-words ${n.danger ? 'font-semibold text-red-800' : ''}`}>{n.text}</span>
                ))}
                {opts.extra ? (
                  <button type="button" data-undo-extra onClick={opts.extra.onClick} className="min-h-tap rounded-ui border border-gray-900 bg-white px-3 text-ui-sm font-semibold text-gray-900">
                    {opts.extra.label}
                  </button>
                ) : null}
              </span>
            ),
          }
        : {}),
    }),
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
