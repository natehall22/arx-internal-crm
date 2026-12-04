/** @jest-environment node */
import { renderToStaticMarkup } from 'react-dom/server'

import { ReportsTabs } from '@/components/reports/ReportsTabs'
import { canSeeCoaching, COACHING_ROLES, reportsTabFromParam } from '@/lib/reports-tabs'

const html = (props: Parameters<typeof ReportsTabs>[0]) => renderToStaticMarkup(<ReportsTabs {...props} />)

describe('ReportsTabs', () => {
  it('links Overview, Forecast and Team Coaching and marks only the active one', () => {
    const out = html({ active: 'forecast', forecast: true, coaching: true })
    expect(out).toContain('href="/reports"')
    expect(out).toContain('href="/reports?tab=forecast"')
    expect(out).toContain('href="/reports/coaching"')
    expect(out.match(/aria-current="page"/g)).toHaveLength(1)
    expect(out).toMatch(/aria-current="page"[^>]*>Forecast</)
  })

  it('marks Team Coaching active on the coaching page', () => {
    expect(html({ active: 'coaching', forecast: true, coaching: true })).toMatch(/aria-current="page"[^>]*>Team Coaching</)
  })

  it('hides Forecast without finance', () => {
    const out = html({ active: 'overview', forecast: false, coaching: true })
    expect(out).not.toContain('Forecast')
    expect(out).toContain('Team Coaching')
  })

  it('hides Team Coaching unless allowed, and renders nothing for a single tab', () => {
    expect(html({ active: 'overview', forecast: true })).not.toContain('Team Coaching')
    expect(html({ active: 'overview' })).toBe('')
    expect(html({ active: 'coaching', overview: false, coaching: true })).toBe('')
  })

  it('keeps the 44px tap target and scrolls inside its own box', () => {
    const out = html({ active: 'overview', forecast: true })
    expect(out).toContain('min-h-[44px]')
    expect(out).toContain('overflow-x-auto')
  })
})

describe('reports tab rules', () => {
  it('?tab= only knows forecast', () => {
    expect(reportsTabFromParam('forecast')).toBe('forecast')
    for (const v of [null, undefined, '', 'coaching', 'x']) expect(reportsTabFromParam(v)).toBe('overview')
  })
  it('coaching tab uses the same roles as the page', () => {
    for (const r of COACHING_ROLES) expect(canSeeCoaching(r)).toBe(true)
    expect(canSeeCoaching('operations')).toBe(false)
    expect(canSeeCoaching('field_tech')).toBe(false)
    expect(canSeeCoaching(null)).toBe(false)
  })
})
