'use client'

import { Check, Search } from 'lucide-react'
import { useId, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/field'
import { cn } from '@/lib/cn'

export type PickOption = { id: string; title: string; detail?: string | null }

/**
 * Pick one thing by typing part of it. Picked = shown as a line with "Change". The list sits in the page (it works inside a sheet on a phone)
 * and works with the arrow keys. `extra` = a last row that is always offered ("Add … as a new supplier").
 */
export function PickBox({ label, placeholder, picked, typed, onType, options, note, extra, onPick, onClear, error, autoFocus }: {
  label: string; placeholder: string; picked: PickOption | null; typed: string; onType: (v: string) => void; options: readonly PickOption[]
  /** Said in place of the list: "Looking…", "No job matches". */ note?: string | null
  extra?: { label: string; onPick: () => void } | null; onPick: (id: string) => void; onClear: () => void; error?: string | null; autoFocus?: boolean
}) {
  const [open, setOpen] = useState(false)
  /** The row the arrow keys are on. -1 = none yet, so the first arrow down lands on the first match. */
  const [at, setAt] = useState(-1)
  const listId = useId()
  const box = useRef<HTMLDivElement>(null)
  const rows = [...options.map((o) => ({ ...o, go: () => onPick(o.id) })), ...(extra ? [{ id: 'extra', title: extra.label, detail: null, go: extra.onPick }] : [])]
  const show = open && (rows.length > 0 || !!note)
  const choose = (i: number) => { const r = rows[i]; if (r) { r.go(); setOpen(false); setAt(-1) } }
  // Back to typing: the box is only there after this render.
  const change = () => { onClear(); setOpen(true); requestAnimationFrame(() => { box.current?.querySelector('input')?.focus() }) }

  return (
    <div ref={box} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) { setOpen(false); setAt(-1) } }}>
      {picked ? (
        <div className="flex flex-col gap-1.5">
          <span className="field-label text-ui-sm font-semibold text-ink">{label}</span>
          <div className="flex min-h-tap items-center gap-2 rounded-ui border border-surface-line bg-inset py-0.5 pl-3 pr-1">
            <Check aria-hidden="true" className="h-[18px] w-[18px] shrink-0 text-ink" strokeWidth={2.25} />
            <span className="min-w-0 flex-1 text-ui-base text-ink"><span className="block break-words font-semibold">{picked.title}</span>{picked.detail ? <span className="block break-words text-ui-sm">{picked.detail}</span> : null}</span>
            <Button size="sm" variant="ghost" aria-label={`Change ${label.toLowerCase()}`} onClick={change}>Change</Button>
          </div>
        </div>
      ) : (
        <Field label={label} error={error}>
          {(f) => (
            <Input {...f} type="search" autoComplete="off" role="combobox" aria-expanded={show} aria-controls={listId} aria-activedescendant={show && rows[at] ? `${listId}-${at}` : undefined} data-suggest-open={show ? 'true' : undefined} autoFocus={autoFocus} maxLength={120}
              placeholder={placeholder} icon={<Search className="h-[18px] w-[18px]" strokeWidth={1.75} />} value={typed}
              onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onChange={(e) => { onType(e.target.value); setOpen(true); setAt(-1) }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') return setOpen(false)
                if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setAt((i) => Math.min(i + 1, rows.length - 1)) }
                if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)) }
                // Enter picks the row, or the first match of what was typed; it never sends a half-filled form.
                if (e.key === 'Enter') { e.preventDefault(); if (show && (at >= 0 || typed.trim())) choose(Math.max(at, 0)) }
              }} />
          )}
        </Field>
      )}
      {show && !picked ? (
        <ul id={listId} role="listbox" aria-label={label} className="mt-1 max-h-64 overflow-y-auto rounded-ui border border-surface-line bg-surface shadow-card">
          {rows.map((r, i) => (
            <li key={r.id} id={`${listId}-${i}`} role="option" aria-selected={i === at}>
              {/* Mouse down keeps the box focused, so the list is still there for the click. */}
              <button type="button" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(i)} className={cn('flex min-h-tap w-full flex-col justify-center px-3 py-1.5 text-left text-ui-base text-ink hover:bg-inset', i === at && 'bg-inset')}>
                <span className="break-words font-semibold">{r.title}</span>
                {r.detail ? <span className="break-words text-ui-sm">{r.detail}</span> : null}
              </button>
            </li>
          ))}
          {note ? <li role="option" aria-selected={false} aria-disabled="true" className="px-3 py-2.5 text-ui-base text-ink">{note}</li> : null}
        </ul>
      ) : null}
    </div>
  )
}
