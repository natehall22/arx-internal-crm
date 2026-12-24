'use client'

/**
 * Quote builder, opened by Measure gutters' "Put on quote" (?gutters=only|roof): puts the deal's measured feet on the
 * company's own gutter price book item, once. An existing gutter line is updated, never doubled. No item chosen, or the item
 * not on this quote's price list, says so and adds nothing — never a $0 line. Nothing is saved until the person saves.
 */
import * as React from 'react'

import { toast } from '@/components/ui/toast'

type Item = { id: string; name: string }
type Line = { id: string; pricebook_item_id: string | null; name: string; unit: string; auto_kind?: string | null }

export function useGutterStart<I extends Item>(opts: {
  /** 'only' | 'roof' from the URL; anything else = not a gutter start. */
  mode: string | null
  opportunityId: string | null
  loading: boolean
  /** The quote's status when it is an existing one: only drafts are changed. */
  status: string | null
  items: ReadonlyMap<string, I>
  lines: readonly Line[]
  setItemQuantity: (item: I, quantity: number) => void
  setLineQuantity: (lineId: string, quantity: number) => void
  /** Called once, when the quote is ready: title and step. */
  onStart: (mode: 'only' | 'roof') => void
}) {
  const { mode, opportunityId, loading } = opts
  const [data, setData] = React.useState<{ feet: number; itemId: string; itemName: string } | { problem: string } | null>(null)
  const done = React.useRef(false)
  const active = (mode === 'only' || mode === 'roof') && !!opportunityId

  React.useEffect(() => {
    if (!active) return
    let cancelled = false
    fetch(`/api/gutter-measure/quote?opportunity_id=${encodeURIComponent(opportunityId!)}`, { cache: 'no-store' })
      .then(async (r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled) return
        // roofing-ok: gutter words only show with the gutterMeasure switch on
        if (!d) setData({ problem: 'Could not read the gutter measurement. Add the gutter line by hand.' })
        // roofing-ok: gutter words only show with the gutterMeasure switch on
        else if (!d.measurement) setData({ problem: 'No gutter measurement is saved for this deal.' })
        // roofing-ok: gutter words only show with the gutterMeasure switch on
        else if (!d.item) setData({ problem: 'No gutter price book item is chosen. Choose it on the Measure gutters screen.' })
        else setData({ feet: d.measurement.feet, itemId: d.item.id, itemName: d.item.name })
      })
      // roofing-ok: gutter words only show with the gutterMeasure switch on
      .catch(() => !cancelled && setData({ problem: 'No connection. Add the gutter line by hand.' }))
    return () => {
      cancelled = true
    }
  }, [active, opportunityId])

  React.useEffect(() => {
    if (!active || loading || !data || done.current) return
    if (opts.status && opts.status !== 'draft') return
    done.current = true
    opts.onStart(mode as 'only' | 'roof')
    if ('problem' in data) {
      toast.error(data.problem)
      return
    }
    const item = opts.items.get(data.itemId)
    // A line under the same name (another price list's copy, or typed) is a gutter line too.
    const name = data.itemName.trim().toLowerCase()
    const mine = opts.lines.filter((l) => !l.auto_kind && (l.pricebook_item_id === data.itemId || l.name.trim().toLowerCase() === name))
    // Two gutter lines: which one is the measurement's is the person's call. Say the feet, change nothing.
    // roofing-ok: gutter words only show with the gutterMeasure switch on
    if (mine.length > 1) toast.error(`This quote has ${mine.length} gutter lines, so none was changed. Measured: ${data.feet} ft. Set the feet by hand.`)
    else if (mine.length === 1) opts.setLineQuantity(mine[0].id, data.feet)
    else if (item) opts.setItemQuantity(item, data.feet)
    // roofing-ok: gutter words only show with the gutterMeasure switch on
    else toast.error(`${data.itemName} is not on this quote’s price list. Add the gutter line by hand.`)
    // Once per quote: the callbacks are this render's, on purpose.
  })
}
