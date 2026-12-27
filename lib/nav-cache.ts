/**
 * The last permissions answer this tab got, so the menu keeps its links while the next page loads. It only decides what is
 * drawn (the server checks every page). It is dropped when an answer is not OK, and when anyone signs in or out in any tab:
 * every fresh tab load and every sign-out writes a new random mark to localStorage (no personal data), and a saved answer is
 * used only while the mark is the one it was saved under. No storage = nothing is reused.
 */
export const NAV_SESSION_KEY = 'arx:nav-session'

let saved: { mark: string; data: object } | null = null

function mark(): string | null {
  try {
    return window.localStorage.getItem(NAV_SESSION_KEY)
  } catch {
    return null
  }
}

export function markSessionChanged(): void {
  saved = null
  try {
    window.localStorage.setItem(NAV_SESSION_KEY, `${Date.now()}.${Math.random()}`)
  } catch {
    // Private mode or storage off: mark() answers null there too, so nothing is reused.
  }
}

export function saveNavAnswer(data: object): void {
  const m = mark()
  saved = m ? { mark: m, data } : null
}

export function savedNavAnswer(): object | null {
  return saved && saved.mark === mark() ? saved.data : null
}

export function clearNavAnswer(): void {
  saved = null
}

// A sign-in (password, Google, support switching company) always arrives as a fresh page load.
if (typeof window !== 'undefined') markSessionChanged()
