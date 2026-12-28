/**
 * Put an element at the top of the view and keep it there while the parts above it are still loading, until the person
 * scrolls, taps or types, or HOLD_MS passes. The element does not have to exist yet. Returns the stop function.
 */
export const HOLD_MS = 3000
const TICK_MS = 100
const TOOK_OVER = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

export function holdInView(find: () => HTMLElement | null, opts: { once?: boolean } = {}): () => void {
  // What the page looked like when we last scrolled: the spot's place in the document and the document's height.
  let layout = ''
  let leftAt = 0
  let timer = 0
  let end = 0
  const stop = () => {
    window.clearInterval(timer)
    window.clearTimeout(end)
    TOOK_OVER.forEach((e) => window.removeEventListener(e, stop, true))
  }
  const hold = () => {
    const el = find()
    if (!el) return
    const now = `${Math.round(el.getBoundingClientRect().top + window.scrollY)}/${document.documentElement.scrollHeight}`
    if (now !== layout) {
      el.scrollIntoView({ block: 'start', behavior: 'instant' })
      layout = now
      leftAt = window.scrollY
    } else if (Math.abs(window.scrollY - leftAt) > 2) {
      stop() // nothing moved on the page, yet the view did: the person dragged the scrollbar
    }
  }
  hold()
  if (opts.once) return stop
  TOOK_OVER.forEach((e) => window.addEventListener(e, stop, { capture: true, passive: true }))
  timer = window.setInterval(hold, TICK_MS)
  end = window.setTimeout(stop, HOLD_MS)
  return stop
}
