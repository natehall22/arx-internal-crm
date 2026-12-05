'use client'

import * as React from 'react'

import { Input } from '@/components/ui'
import { googleMapsKey, loadPlacesLibrary } from '@/lib/google-maps-client'
import { singleLine, type PlaceAddress } from '@/lib/places-address'
import { fetchSuggestions, newSessionToken, resolveSuggestion, type LatLng, type Suggestion } from '@/lib/places-client'

/**
 * The street-address box for every staff form: type, tap a Google suggestion, and the form fills street, city, state, ZIP.
 * It is a plain text input first. No map key, Google not loading, the API refusing, or an address Google does not know (a
 * new lot) all leave a normal box that types and submits as before; nothing here ever blocks or errors a form.
 *
 * The form owns every value. `onChange` gets what was typed; `onPick` gets the parsed address once, so one setState can fill
 * all fields (two spread-setStates in a row would overwrite each other). `line` in the pick is what belongs in THIS box:
 * the street (`mode="street"`) or Google's one-line address (`mode="full"`, forms with a single address field).
 *
 * Google loads only through lib/google-maps-client.ts, and only when the box is first focused.
 */
export type AddressPick = PlaceAddress & { line: string }

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onSelect'> & {
  value: string
  onChange: (v: string) => void
  onPick?: (p: AddressPick) => void
  mode?: 'street' | 'full'
  /** Where to lean the results (e.g. the customer's other property). Defaults to where the last address in this tab was picked. */
  bias?: LatLng | null
  /** Class for the wrapper div (layout only); `className` styles the input. */
  containerClassName?: string
}

/** Where this tab last picked an address: the next search leans there, so results follow the company's own area. */
let lastPicked: LatLng | null = null

const MIN_CHARS = 4
const DEBOUNCE_MS = 250

export default function AddressAutocomplete({ value, onChange, onPick, mode = 'street', bias, containerClassName, className, onFocus, onBlur, onKeyDown, id, ...rest }: Props) {
  const reactId = React.useId()
  const listId = `${id ?? reactId}-suggestions`
  const [items, setItems] = React.useState<Suggestion[]>([])
  const [open, setOpen] = React.useState(false)
  const [active, setActive] = React.useState(-1)
  const token = React.useRef<unknown>(null)
  const seq = React.useRef(0)
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const blurTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const dead = React.useRef(false)
  const picking = React.useRef(false)

  React.useEffect(
    () => () => {
      seq.current++
      if (timer.current) clearTimeout(timer.current)
      if (blurTimer.current) clearTimeout(blurTimer.current)
    },
    []
  )

  const close = () => {
    seq.current++
    setOpen(false)
    setActive(-1)
  }

  const search = (text: string) => {
    if (timer.current) clearTimeout(timer.current)
    const mine = ++seq.current
    if (dead.current || !googleMapsKey() || text.trim().length < MIN_CHARS) {
      setItems([])
      setOpen(false)
      return
    }
    timer.current = setTimeout(() => {
      if (!token.current) token.current = newSessionToken()
      fetchSuggestions(text.trim(), { token: token.current, bias: bias ?? lastPicked })
        .then((list) => {
          if (mine !== seq.current) return
          setItems(list)
          setActive(-1)
          setOpen(list.length > 0)
        })
        .catch(() => {
          // Google unavailable: stay a plain box for the rest of this page view.
          dead.current = true
          if (mine === seq.current) {
            setItems([])
            setOpen(false)
          }
        })
    }, DEBOUNCE_MS)
  }

  const pick = (s: Suggestion) => {
    if (picking.current) return
    picking.current = true
    const t = token.current
    token.current = null
    close()
    // If the detail call fails the form still works: the box takes Google's text and the other fields stay as typed.
    resolveSuggestion(s, t)
      .then((p) => {
        if (p.lat !== null && p.lng !== null) lastPicked = { lat: p.lat, lng: p.lng }
        const line = mode === 'full' ? singleLine(p) : p.street || p.formatted.split(',')[0] || s.main
        onChange(line)
        onPick?.({ ...p, line })
      })
      .catch(() => {
        onChange(mode === 'full' ? s.text.replace(/,\s*USA$/i, '') : s.main)
      })
      .finally(() => {
        picking.current = false
      })
  }

  const handleKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(e)
    if (e.defaultPrevented) return
    if (open && items.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActive((a) => (a + 1) % items.length)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActive((a) => (a <= 0 ? items.length - 1 : a - 1))
      } else if (e.key === 'Enter' && active >= 0) {
        // Enter picks only a suggestion the person arrowed to; otherwise it submits the form as it always did.
        e.preventDefault()
        pick(items[active])
      } else if (e.key === 'Escape') {
        close()
      }
    } else if (e.key === 'ArrowDown' && items.length > 0) {
      setOpen(true)
    }
  }

  return (
    <div className={containerClassName ? `relative ${containerClassName}` : 'relative'}>
      <Input
        {...rest}
        id={id}
        value={value}
        className={className}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
        onChange={(e) => {
          onChange(e.target.value)
          search(e.target.value)
        }}
        onFocus={(e) => {
          onFocus?.(e)
          if (blurTimer.current) clearTimeout(blurTimer.current)
          // Warm the loader on first focus so the first suggestion is not slow; a failure just leaves the plain box.
          if (!dead.current && googleMapsKey()) loadPlacesLibrary().catch(() => (dead.current = true))
        }}
        onBlur={(e) => {
          onBlur?.(e)
          blurTimer.current = setTimeout(close, 200)
        }}
        onKeyDown={handleKey}
      />
      {open && items.length > 0 ? (
        // In the page flow (not a floating layer) so it never hides behind, or gets clipped by, a bottom sheet or dialog.
        <ul id={listId} role="listbox" aria-label="Address suggestions" className="mt-1 overflow-hidden rounded-ui border border-surface-line bg-surface">
          {items.map((s, i) => (
            <li
              key={s.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={`flex min-h-tap cursor-pointer flex-col justify-center px-3 py-2 text-ink ${i === active ? 'bg-surface-line' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (blurTimer.current) clearTimeout(blurTimer.current)
                pick(s)
              }}
            >
              <span className="text-base font-semibold">{s.main}</span>
              {s.secondary ? <span className="text-ui-sm">{s.secondary}</span> : null}
            </li>
          ))}
          <li role="presentation" className="px-3 py-1 text-right text-ui-sm text-ink">Powered by Google</li>
        </ul>
      ) : null}
    </div>
  )
}

/** For a plain `<form action>` (server action) that reads the box by `name`: holds its own text, starts from `defaultValue`. Single-line address. */
export function AddressAutocompleteInForm({ defaultValue = '', ...rest }: Omit<Props, 'value' | 'onChange' | 'onPick' | 'mode'> & { defaultValue?: string }) {
  const [v, setV] = React.useState(defaultValue)
  return <AddressAutocomplete {...rest} mode="full" value={v} onChange={setV} />
}
