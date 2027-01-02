import type { FocusEvent, MouseEvent } from 'react'

/**
 * A box that already shows a number ("0.00", "85.00") is replaced by what is typed, never appended to (120 once saved as 0.00120).
 * Spread on the builder's root: it covers every number and decimal box under it. The tap that focused a box puts a caret back
 * (iPhone Safari too), so it is selected again after the focus and after that tap. A second tap places the caret as usual.
 */
const numberBox = (t: EventTarget | null): t is HTMLInputElement => t instanceof HTMLInputElement && (t.type === 'number' || t.inputMode === 'decimal')
let tapped: HTMLInputElement | null = null
/** Something was typed since the box took the focus. The value alone can't say: 12000.55 typed over 1200 passes through "1200". */
let typed = false

export const selectNumbers = {
  onMouseDownCapture(e: MouseEvent) {
    tapped = numberBox(e.target) && document.activeElement !== e.target ? e.target : null
  },
  onFocusCapture(e: FocusEvent) {
    const box = e.target
    if (!numberBox(box)) return
    typed = false
    box.select()
    setTimeout(() => { if (document.activeElement === box && !typed) box.select() }, 0)
  },
  onInputCapture() {
    typed = true
  },
  onClickCapture(e: MouseEvent) {
    // Never once something was typed: the click can arrive after the first key, and selecting then would eat it.
    if (tapped && e.target === tapped && !typed) tapped.select()
    tapped = null
  },
}
