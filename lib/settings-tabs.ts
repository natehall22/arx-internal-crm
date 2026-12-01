/** Tabs of /settings whose fields are saved by the page's one "Save Settings" button (POST /api/settings). The rest are links or save themselves. */
const SAVEABLE_TABS = ['notifications', 'calendar', 'ai', 'display'] as const

export function settingsTabHasSave(tab: string): boolean {
  return (SAVEABLE_TABS as readonly string[]).includes(tab)
}
