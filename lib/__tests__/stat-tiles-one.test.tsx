import { execFileSync } from 'child_process'
import path from 'path'
import { render, screen } from '@testing-library/react'

import { StatTiles } from '@/components/ui/stat-tiles'

// The kit's StatTiles is THE number tile. These local copies are being moved onto it screen by screen
// (design-crm-layout-system.md section 5: S-6 Billing, S-7 Dashboard, S-8 Reports, S-10 Payroll); the list may only shrink.
const STILL_LOCAL = new Set([
  'app/admin/goals/GoalsClient.tsx',
  'app/reports/page.tsx',
  'components/payroll/PayrollStatementView.tsx',
  'components/referral-partners/MyPartnersCard.tsx',
  'components/dashboard/CardGrid.tsx',
  'app/sisu/IncentivesClient.tsx', // light since 2026-12-15; its local stat tile moves to StatTiles with the kit move (KR-87)
])

describe('one number tile', () => {
  it('no new local tile component outside components/ui', () => {
    const out = execFileSync('git', ['grep', '-lE', 'function (Kpi|KpiTile|KpiTiles|Stat|StatChip|Tile|SummaryCard)\\b', '--', 'app/*.tsx', 'components/*.tsx'], { cwd: path.join(__dirname, '../..'), encoding: 'utf8' }).split('\n').filter(Boolean)
    const extra = out.filter((f) => !f.startsWith('components/ui/') && !STILL_LOCAL.has(f))
    expect(extra).toEqual([])
  })
})

describe('StatTiles', () => {
  it('shows the value, a dash (never 0) for an unloaded number, and links the tile', () => {
    render(<StatTiles tiles={[{ label: 'Billed', value: '$1,000', href: '/billing' }, { label: 'Overdue', value: null }, { label: 'Open', value: 0 }]} />)
    expect(screen.getByText('$1,000')).toBeTruthy()
    expect(screen.getByText('—')).toBeTruthy()
    expect(screen.getByText('0')).toBeTruthy()
    expect(screen.getByText('Billed').closest('a')?.getAttribute('href')).toBe('/billing')
    expect(screen.getByText('Overdue').closest('a')).toBeNull()
  })
})

test('a row of amounts is sized to its longest one, the same for every tile (.tile-fit, globals.css)', () => {
  const box = render(<StatTiles tiles={[{ label: 'Billed this month', value: '$45,645', icon: 'dollar' }, { label: 'Quotes out', value: '$1,230,684', icon: 'file' }] as never} />).container
  const fits = Array.from(box.querySelectorAll<HTMLElement>('.tile-fit'))
  expect(fits.map((f) => f.style.getPropertyValue('--fit-chars'))).toEqual(['10', '10'])
  expect(fits.map((f) => f.textContent)).toEqual(['$45,645', '$1,230,684'])
  expect(box.innerHTML).toContain('lg:grid-cols-2')
})

test('counts alone are not resized', () => {
  expect(render(<StatTiles tiles={[{ label: 'Sits', value: 4 }, { label: 'Next visit', value: 'Not scheduled' }]} />).container.querySelector('.tile-fit')).toBeNull()
})
