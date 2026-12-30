/**
 * Put an element at the top of the view and keep it there while the parts above it are still loading, until the person
 * scrolls, taps or types, or HOLD_MS passes after it is first drawn. It does not have to exist or show yet (a card still
 * reading its data stays hidden): it is waited for up to WAIT_MS. Returns the stop function.
 */
export const HOLD_MS = 3000
export const WAIT_MS = 20000
const TICK_MS = 100
const TOOK_OVER = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

export function holdInView(find: () => HTMLElement | null, opts: { once?: boolean } = {}): () => void {
  // What the page looked like when we last scrolled: the spot's place in the document and the document's height.
  let layout = ''
  // While the spot is not drawn, a page that moved without growing or shrinking was moved by the person (a dragged scrollbar).
  let seenY = window.scrollY
  let seenHeight = document.documentElement.scrollHeight
  let leftAt = 0
  let timer = 0
  let end = 0
  let cap = 0
  const stop = () => {
    window.clearInterval(timer)
    window.clearTimeout(end)
    window.clearTimeout(cap)
    TOOK_OVER.forEach((e) => window.removeEventListener(e, stop, true))
  }
  const hold = () => {
    const el = find()
    if (!end) {
      const height = document.documentElement.scrollHeight
      if (height === seenHeight && Math.abs(window.scrollY - seenY) > 2) return stop()
      seenY = window.scrollY
      seenHeight = height
    }
    if (!el) return
    if (!end && !opts.once && el.getClientRects().length > 0) end = window.setTimeout(stop, HOLD_MS)
    const now = `${Math.round(el.getBoundingClientRect().top + window.scrollY)}/${document.documentElement.scrollHeight}`
    if (now !== layout) {
      el.scrollIntoView({ block: 'start', behavior: 'instant' })
      layout = now
      leftAt = window.scrollY
      seenY = leftAt
    } else if (Math.abs(window.scrollY - leftAt) > 2) {
      stop() // nothing moved on the page, yet the view did: the person dragged the scrollbar
    }
  }
  hold()
  if (opts.once) return stop
  TOOK_OVER.forEach((e) => window.addEventListener(e, stop, { capture: true, passive: true }))
  timer = window.setInterval(hold, TICK_MS)
  cap = window.setTimeout(stop, WAIT_MS)
  return stop
}
