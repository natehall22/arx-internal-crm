import { settingsTabHasSave } from '@/lib/settings-tabs'

describe('settingsTabHasSave', () => {
  it('shows Save only where the page button saves something', () => {
    for (const t of ['notifications', 'calendar', 'ai', 'display']) expect(settingsTabHasSave(t)).toBe(true)
    for (const t of ['suppliers', 'announcements', 'connect', 'reports']) expect(settingsTabHasSave(t)).toBe(false)
  })
})
