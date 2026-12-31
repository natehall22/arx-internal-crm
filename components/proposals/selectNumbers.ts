import type { FocusEvent, MouseEvent } from 'react'

/**
 * A box that already shows a number ("0.00", "85.00") is replaced by what is typed, never appended to (120 once saved as 0.00120).
 * Spread on the builder's root: it covers every number and decimal box under it. The tap that focused a box puts a caret back
 * (iPhone Safari too), so it is selected again after the focus and after that tap. A second tap places the caret as usual.
 */
const numberBox = (t: EventTarget | null): t is HTMLInputElement => t instanceof HTMLInputElement && (t.type === 'number' || t.inputMode === 'decimal')
/** A box may add thousands commas when it is left and drop them when it is entered: the same number either way. */
const same = (a: string, b: string) => a.replace(/,/g, '') === b.replace(/,/g, '')
let tapped: { box: HTMLInputElement; was: string } | null = null

export const selectNumbers = {
  onMouseDownCapture(e: MouseEvent) {
    tapped = numberBox(e.target) && document.activeElement !== e.target ? { box: e.target, was: e.target.value } : null
  },
  onFocusCapture(e: FocusEvent) {
    const box = e.target
    if (!numberBox(box)) return
    const was = box.value
    box.select()
    setTimeout(() => { if (document.activeElement === box && same(box.value, was)) box.select() }, 0)
  },
  onClickCapture(e: MouseEvent) {
    // Never once something was typed: the click can arrive after the first key, and selecting then would eat it.
    if (tapped && e.target === tapped.box && same(tapped.box.value, tapped.was)) tapped.box.select()
    tapped = null
  },
}
