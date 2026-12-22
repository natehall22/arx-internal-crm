/**
 * Each person's own screen theme (staff screens): Light (default, for everyone) or Dark, opt-in. Remembered on the device per
 * person (`arx-theme:<user id>` in localStorage). The device's own dark mode is never followed (owner rule). `<html data-theme>`
 * is what the dark rules read (lib/theme-tokens.ts); light-only pages ignore it. `themeScript` runs in <head> before the first
 * paint, so there is no flash. Client-safe, no imports.
 */
export const THEME_MODES = ['light', 'dark'] as const
export type ThemeMode = (typeof THEME_MODES)[number]
export const THEME_MODE_LABELS: Record<ThemeMode, string> = { light: 'Light', dark: 'Dark' }
/** Fired on window after the theme changes. */
export const THEME_EVENT = 'arx:theme'

export function themeKey(userId: string): string {
  return `arx-theme:${userId}`
}

/** The person who is signed in, as the root layout put it on <html>: the key for anything remembered per person on this device. */
export const viewerId = () => document.documentElement.getAttribute('data-uid') || 'anon'

export function readThemeMode(userId: string): ThemeMode {
  try {
    return window.localStorage.getItem(themeKey(userId)) === 'dark' ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

export function applyTheme(mode: ThemeMode): void {
  document.documentElement.setAttribute('data-theme', mode)
  window.dispatchEvent(new Event(THEME_EVENT))
}

export function saveThemeMode(userId: string, mode: ThemeMode): void {
  try {
    window.localStorage.setItem(themeKey(userId), mode)
  } catch {
    // Private mode / blocked storage: the choice lasts for this page only.
  }
  applyTheme(mode)
}

/** The before-paint script for a signed-in person. null for anything that is not a plain id (it goes into a <script>). */
export function themeScript(userId: string | null): string | null {
  if (!userId || !/^[A-Za-z0-9_-]{1,64}$/.test(userId)) return null
  return `(function(){var m=null;try{m=localStorage.getItem('${themeKey(userId)}')}catch(e){}document.documentElement.setAttribute('data-theme',m==='dark'?'dark':'light')})()`
}
