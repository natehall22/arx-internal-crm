'use client'

import * as React from 'react'

import { cn } from '@/lib/cn'

/**
 * Drag-and-drop area that is also a normal file picker (tap / click / Enter / Space opens the picker), for every
 * "add files" control (Nathan: any upload supports drag and drop alongside the picker). Phone-first: the whole area is
 * a ≥44px button, no hover-only state. Hands the chosen files to `onFiles`; the caller uploads them.
 */
export function FileDropZone({
  onFiles,
  accept,
  multiple = true,
  disabled = false,
  label = 'Drop files here or tap to choose',
  hint,
  compact = false,
  className,
}: {
  onFiles: (files: File[]) => void
  accept?: string
  multiple?: boolean
  disabled?: boolean
  label?: string
  hint?: string
  /** One-line, 44px-tall zone for a control that sits in a row of buttons (one per list item). */
  compact?: boolean
  className?: string
}) {
  const inputRef = React.useRef<HTMLInputElement>(null)
  const [over, setOver] = React.useState(false)
  const hintId = React.useId()

  const take = (list: FileList | null | undefined) => {
    const files = list ? Array.from(list).filter((f) => f.size > 0) : []
    if (files.length === 0) return
    onFiles(multiple ? files : files.slice(0, 1))
  }

  return (
    <div className={className}>
      <button
        type="button"
        disabled={disabled}
        aria-describedby={hint ? hintId : undefined}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault()
          if (!disabled) setOver(true)
        }}
        onDragEnter={(e) => {
          e.preventDefault()
          if (!disabled) setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          if (!disabled) take(e.dataTransfer?.files)
        }}
        className={cn(
          'flex w-full flex-col items-center justify-center gap-1 rounded-ui border-2 border-dashed text-center text-ui-base font-semibold text-ink',
          compact ? 'min-h-[2.75rem] px-3 py-2' : 'min-h-[5.5rem] px-4 py-4',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 disabled:bg-gray-100 disabled:text-gray-600 disabled:border-gray-300',
          over ? 'border-brand-700 bg-brand-50' : 'border-surface-line bg-surface'
        )}
      >
        <span>{label}</span>
        {hint ? (
          <span id={hintId} className="text-ui-sm font-normal text-ink">
            {hint}
          </span>
        ) : null}
      </button>
      <input
        ref={inputRef}
        type="file"
        // display:none — the zone button above is the one control (still opens the picker via ref.click(); drag and drop
        // goes to the button's onDrop). A 1px sr-only input would be a second, tiny tap target.
        hidden
        tabIndex={-1}
        aria-hidden
        accept={accept}
        multiple={multiple}
        onChange={(e) => {
          take(e.target.files)
          e.target.value = ''
        }}
      />
    </div>
  )
}
