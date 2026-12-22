/**
 * Each person's own screen theme (staff screens): Match device (default), Light or Dark. Remembered on the device per person
 * (`arx-theme:<user id>` in localStorage). `<html data-theme>` is what the dark rules read (lib/theme-tokens.ts); light-only
 * pages ignore it. `themeScript` runs in <head> before the first paint, so there is no flash. Client-safe, no imports.
 */
export const THEME_MODES = ['system', 'light', 'dark'] as const
export type ThemeMode = (typeof THEME_MODES)[number]
export const THEME_MODE_LABELS: Record<ThemeMode, string> = { system: 'Match device', light: 'Light', dark: 'Dark' }
/** Fired on window after the theme changes. */
export const THEME_EVENT = 'arx:theme'

export function themeKey(userId: string): string {
  return `arx-theme:${userId}`
}

export function readThemeMode(userId: string): ThemeMode {
  try {
    const v = window.localStorage.getItem(themeKey(userId))
    return (THEME_MODES as readonly string[]).includes(String(v)) ? (v as ThemeMode) : 'system'
  } catch {
    return 'system'
  }
}

export function resolveTheme(mode: ThemeMode, deviceDark: boolean): 'light' | 'dark' {
  return mode === 'system' ? (deviceDark ? 'dark' : 'light') : mode
}

export function applyTheme(mode: ThemeMode): void {
  const dark = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches
  document.documentElement.setAttribute('data-theme', resolveTheme(mode, dark))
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
  return `(function(){var d=document.documentElement,m=null,q=window.matchMedia?window.matchMedia('(prefers-color-scheme: dark)'):null;function a(){try{m=localStorage.getItem('${themeKey(userId)}')}catch(e){}d.setAttribute('data-theme',m==='dark'||(m!=='light'&&q&&q.matches)?'dark':'light')}a();if(q&&q.addEventListener)q.addEventListener('change',a)})()`
}
