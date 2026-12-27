/** Which routes get the staff loading screen (menu + page shape) and which the plain spinner (app/loading.tsx). */
import { existsSync, readdirSync, readFileSync } from 'fs'
import path from 'path'

const APP = path.join(process.cwd(), 'app')

const pages = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? pages(path.join(dir, e.name)) : e.name === 'page.tsx' ? [dir] : []))

function loadingFor(dir: string): 'staff' | 'spinner' | 'own' {
  for (let d = dir; ; d = path.dirname(d)) {
    const file = path.join(d, 'loading.tsx')
    if (existsSync(file)) {
      if (d === APP) return 'spinner'
      const source = readFileSync(file, 'utf8')
      if (source.includes("from '@/app/loading'")) return 'spinner'
      return source.includes('page-loading') ? 'staff' : 'own'
    }
  }
}

const routes = pages(APP).map((dir) => ({ route: '/' + path.relative(APP, dir), loading: loadingFor(dir) }))

// Customers, crews, subs, vendors, signers, pay links, portal, canvass, sign-in and the public pages.
const NOT_STAFF = /^\/($|\(canvass-app\)|book|builders|change-orders|comp-agreements|contracts|crew($|\/)|login|m\/|mcp|oauth|pay\/|payroll\/approve|po\/|portal|privacy|q\/|r\/|reset-password|s\/|sign\/|subs|terms|trial|two-step|foundercalendar)/

describe('loading screens by route', () => {
  it('nobody outside staff ever gets the staff menu or page shape', () => {
    const outside = routes.filter((r) => NOT_STAFF.test(r.route))
    expect(outside.length).toBeGreaterThan(20)
    expect(outside.filter((r) => r.loading !== 'spinner')).toEqual([])
  })
  it('the daily staff pages keep the menu while they load', () => {
    for (const route of ['/today', '/dashboard', '/ops', '/ops/schedule', '/projects', '/customers', '/settings', '/admin/users', '/proposals/builder', '/inside-sales', '/billing']) {
      expect([route, routes.find((r) => r.route === route)?.loading]).toEqual([route, 'staff'])
    }
  })
  it('pages made to be printed load with the plain spinner', () => {
    for (const route of ['/ops/jobs/[id]/measure/print', '/opportunities/[id]/measure/print', '/customers/[id]/statement', '/commissions/statement', '/admin/print-kit/appointment-cards']) {
      expect([route, routes.find((r) => r.route === route)?.loading]).toEqual([route, 'spinner'])
    }
  })
  it('the root screen is a spinner with no brand, menu or words to see', () => {
    const root = readFileSync(path.join(APP, 'loading.tsx'), 'utf8')
    expect(root).not.toMatch(/Nav|Skeleton|ARX|page-loading/)
  })
})
