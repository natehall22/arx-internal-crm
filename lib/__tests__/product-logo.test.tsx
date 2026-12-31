/** The product logo is staff-only: it shows where no company is behind the page and on the platform staff screen. */
import fs from 'fs'
import path from 'path'

import { render } from '@testing-library/react'

import AuthShell from '@/components/AuthShell'
import ProductLogo from '@/components/ProductLogo'
import { authShellCompanyFor, productPageIcons, type LoginCompany } from '@/lib/company-login'
import { getRequestHostFence } from '@/lib/company-host-server'
import { PRODUCT_ICONS, PRODUCT_LOGO, PRODUCT_NAME } from '@/lib/product'

jest.mock('@/lib/company-host-server', () => ({ getRequestHostFence: jest.fn() }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: jest.fn(() => { throw new Error('no company row is read for icons') }) }))

const fence = getRequestHostFence as jest.Mock
const images = (login: LoginCompany) => {
  const { container } = render(
    <AuthShell title="Sign in" company={authShellCompanyFor(login)}>
      <span />
    </AuthShell>
  )
  return Array.from(container.querySelectorAll('img')).map((i) => i.getAttribute('src'))
}

describe('the signed-out pages', () => {
  it('bare product address: the product logo, named for screen readers, and no company artwork', () => {
    expect(images({ state: 'apex' })).toEqual([PRODUCT_LOGO.onDark])
  })

  it('the original company (legacy address) keeps its own mark', () => {
    expect(images({ state: 'legacy' })).toEqual(['/brand/arx-mark-cream.png'])
  })

  it('a company address shows that company only', () => {
    const company = { state: 'company' as const, orgId: 'o1', name: 'Summit Lawn Care', email: '', logoSrc: '/api/company-logo?v=1' }
    expect(images(company)).toEqual(['/api/company-logo?v=1'])
    expect(images({ ...company, logoSrc: null })).toEqual([])
    expect(images({ state: 'unavailable' })).toEqual([])
  })
})

describe('tab and home-screen icons', () => {
  it('product icons only on the bare product address', async () => {
    fence.mockResolvedValue({ kind: 'closed', reason: 'apex' })
    expect(await productPageIcons()).toEqual({ icons: PRODUCT_ICONS })
    for (const other of [{ kind: 'open' }, { kind: 'org', orgId: 'o1' }, { kind: 'closed', reason: 'unknown' }, { kind: 'closed', reason: 'lookup_error' }]) {
      fence.mockResolvedValue(other)
      expect(await productPageIcons()).toEqual({})
    }
  })

  it('every listed file is in public/', () => {
    const urls = [...PRODUCT_ICONS.icon, ...PRODUCT_ICONS.apple].map((i) => i.url).concat(PRODUCT_LOGO.onLight, PRODUCT_LOGO.onDark)
    for (const url of urls) expect(fs.existsSync(path.join(process.cwd(), 'public', url))).toBe(true)
  })
})

it('on a themed page: one logo per theme', () => {
  const { getAllByAltText } = render(<ProductLogo surface="page" />)
  const [light, dark] = getAllByAltText(PRODUCT_NAME)
  expect(light.getAttribute('src')).toBe(PRODUCT_LOGO.onLight)
  expect(light.className).toContain('[html[data-theme=dark]_&]:hidden')
  expect(dark.getAttribute('src')).toBe(PRODUCT_LOGO.onDark)
  expect(dark.className.split(' ')).toContain('hidden')
})

it('no customer or crew surface can reach the product artwork: its users are this list and no other', () => {
  // From app/page.tsx on: the product's own public pages (bare product address only).
  const ALLOWED = [
    'lib/product.ts', 'lib/company-login.ts', 'components/ProductLogo.tsx', 'components/AuthShell.tsx', 'app/login/page.tsx',
    'app/reset-password/page.tsx', 'app/support/page.tsx',
    'app/page.tsx', 'app/trial/layout.tsx', 'components/landing/front/FrontPage.tsx', 'components/landing/front/WalkthroughForm.tsx',
    'app/terms/page.tsx', 'app/privacy/page.tsx',
    // HQ: the product owners' own address (lib/hq/), "not found" on every company's.
    'app/hq/layout.tsx', 'components/hq/HqShell.tsx', 'components/hq/SignIn.tsx',
  ]
  const uses = /brand\/capitol|ProductLogo|PRODUCT_LOGO|PRODUCT_ICONS|productPageIcons/
  const walk = (dir: string): string[] =>
    fs.readdirSync(path.join(process.cwd(), dir), { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? (e.name === '__tests__' ? [] : walk(`${dir}/${e.name}`)) : /\.(tsx?|jsx?|css|json)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []
    )
  const found = ['app', 'components', 'lib', 'public'].flatMap(walk).filter((f) => !f.startsWith('public/pdfjs') && uses.test(fs.readFileSync(path.join(process.cwd(), f), 'utf8')))
  expect(found.filter((f) => !ALLOWED.includes(f))).toEqual([])
})
