/**
 * Every page a Today or Dashboard card (or Needs you row / fix link) opens has a way back: it renders Nav (which draws
 * "← Today" / "← Dashboard") or its own BackLink, somewhere in the page's own components.
 * @jest-environment jsdom
 */
import fs from 'fs'
import path from 'path'
import { render, screen } from '@testing-library/react'

import BackLink, { BackHome } from '@/components/BackLink'
import { PREV_KEY } from '@/lib/in-app-history'

let pathname = '/billing'
jest.mock('next/navigation', () => ({ usePathname: () => pathname, useRouter: () => ({ back: jest.fn() }) }))

const DESTINATIONS = [
  '/admin/bonuses', '/admin/comp-plans', '/admin/goals', '/admin/texting', '/ai-changes/[id]', '/appointments', '/appointments/feedback',
  '/appointments/close-feedback', '/billing', '/c/[customerId]', '/c/[customerId]/d/[dealId]/[tab]', '/c/lead/[leadId]', '/customers/[id]',
  '/equipment', '/inventory', '/invoices/[invoiceId]/print', '/leads', '/leads/[id]', '/my-day', '/opportunities', '/opportunities/[id]',
  '/ops', '/ops/checkups', '/ops/jobs/[id]', '/ops/schedule', '/projects', '/proposals', '/proposals/[id]', '/reports/coaching',
  '/reports/explore', '/reminders/print', '/signing', '/sisu', '/sisu/store/manage', '/team', '/work-orders', '/work-orders/[id]',
]

const root = path.join(__dirname, '../..')
const fileFor = (base: string) => ['.tsx', '.ts', '/index.tsx'].map((e) => base + e).find((f) => fs.existsSync(f))
function hasWayBack(file: string, seen = new Set<string>()): boolean {
  if (seen.has(file) || seen.size > 60) return false
  seen.add(file)
  const src = fs.readFileSync(file, 'utf8')
  if (/<(Nav|BackLink|SettingsBackLink)\b/.test(src)) return true
  return Array.from(src.matchAll(/from '((?:@\/|\.\.?\/)[^']+)'/g)).some(([, spec]) => {
    if (spec.startsWith('@/lib/')) return false
    const next = fileFor(spec.startsWith('@/') ? path.join(root, spec.slice(2)) : path.resolve(path.dirname(file), spec))
    return !!next && hasWayBack(next, seen)
  })
}

describe('card destinations', () => {
  it.each(DESTINATIONS)('%s has a way back', (route) => {
    const page = path.join(root, 'app', route, 'page.tsx')
    expect(fs.existsSync(page)).toBe(true)
    // A layout above the page may draw it.
    let dir = path.dirname(page)
    const files = [page]
    while (dir !== path.join(root, 'app')) {
      if (fs.existsSync(path.join(dir, 'layout.tsx'))) files.push(path.join(dir, 'layout.tsx'))
      dir = path.dirname(dir)
    }
    expect(files.some((f) => hasWayBack(f))).toBe(true)
  })
})

describe('BackHome', () => {
  const from = (prev: string) => {
    window.history.pushState({}, '', '/x')
    window.history.replaceState({ [PREV_KEY]: prev }, '')
  }
  it('names where it goes, only from Today or Dashboard, and never doubles a page’s own link', () => {
    from('/dashboard')
    const a = render(<BackHome />)
    expect(screen.getByTestId('back-link').textContent).toBe('← Dashboard')
    a.unmount()
    const b = render(<><BackLink href="/ops" label="Board" /><BackHome /></>)
    expect(screen.getAllByTestId('back-link')).toHaveLength(1)
    expect(screen.getByTestId('back-link').textContent).toBe('← Dashboard')
    b.unmount()
    from('/leads')
    render(<BackHome />)
    expect(screen.queryByTestId('back-link')).toBeNull()
  })
})
