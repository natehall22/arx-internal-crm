'use client'

import * as React from 'react'

import { cn } from '@/lib/cn'

// What the system's own picker reads from a file name when the file arrives with no type, or an odd one.
const TYPE_BY_EXTENSION: Record<string, string> = {
  heic: 'image/heic', heif: 'image/heif', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', svg: 'image/svg+xml',
  jfif: 'image/jpeg', pdf: 'application/pdf', csv: 'text/csv', txt: 'text/plain', zip: 'application/zip',
}

/** Does a file fit an `accept` list (".csv,text/csv,image/*")? Matched the way the browser's picker does it: by extension,
 *  by the file's type, or by the type its extension stands for. No list = anything. A file with neither a type nor an
 *  extension cannot be judged here, so the caller's own check gets it. */
export function accepts(accept: string | undefined, file: { name: string; type: string }): boolean {
  const rules = (accept ?? '').split(',').map((r) => r.trim().toLowerCase()).filter(Boolean)
  if (rules.length === 0) return true
  const name = file.name.toLowerCase()
  if (!file.type && !name.includes('.')) return true
  const types = [(file.type || '').toLowerCase(), TYPE_BY_EXTENSION[name.slice(name.lastIndexOf('.') + 1)] ?? '']
  return rules.some((r) =>
    r.startsWith('.') ? name.endsWith(r) : types.some((t) => (r.endsWith('/*') ? t.startsWith(r.slice(0, -1)) : t === r))
  )
}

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
  converts = false,
  callerChecks = false,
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
  /** The caller turns other pictures (an iPhone HEIC) into an accepted type before sending, and checks the result itself:
   *  any picture is handed over. */
  converts?: boolean
  /** The caller lists what it will not take itself (with a reason): every dropped file is handed over. */
  callerChecks?: boolean
  className?: string
}) {
  const inputRef = React.useRef<HTMLInputElement>(null)
  const [over, setOver] = React.useState(false)
  const hintId = React.useId()
  const [refused, setRefused] = React.useState<string | null>(null)

  const take = (list: FileList | null | undefined) => {
    const dropped = list ? Array.from(list).filter((f) => callerChecks || f.size > 0) : [] // a caller that checks is told of empty files too
    // The picker already limits by `accept`; a drop does not, so the same rule is applied here.
    const fits = (f: File) => callerChecks || accepts(accept, f) || (converts && accepts('image/*', f))
    const files = dropped.filter(fits)
    const bad = dropped.filter((f) => !fits(f))
    setRefused(bad.length ? `Can’t use ${bad[0].name}${bad.length > 1 ? ` and ${bad.length - 1} more` : ''}. Pick a different kind of file.` : null)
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
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300',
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
      {refused ? (
        <p role="alert" className="mt-1 break-words text-ui-sm font-semibold text-red-800">
          {refused}
        </p>
      ) : null}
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
