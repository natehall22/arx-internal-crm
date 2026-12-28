/**
 * Terms and Privacy: the product's pages show only when the new front page does; every other address keeps its page as it was.
 * @jest-environment node
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { PRIVACY, TERMS } from './words'

let on = false
const loadLoginCompany = jest.fn(async () => ({ state: 'legacy' }))
jest.mock('next/headers', () => ({ headers: () => ({ get: () => null }) }))
jest.mock('@/lib/front-page', () => ({ showsNewFrontPage: () => on }))
jest.mock('@/lib/company-login', () => ({ loadLoginCompany: () => loadLoginCompany(), productPageIcons: async () => ({ icons: 'product icons' }) }))
jest.mock('../front/fonts', () => ({ serif: { variable: '' } }))
jest.mock('../front/FrontPage', () => ({ Logo: () => null }))

const page = async (name: 'terms' | 'privacy') => {
  const m = name === 'terms' ? await import('@/app/terms/page') : await import('@/app/privacy/page')
  return { html: renderToStaticMarkup(await m.default()), meta: await m.generateMetadata() }
}

it.each(['terms', 'privacy'] as const)('%s: switched off, the page and its title are as they were', async (name) => {
  on = false
  const { html, meta } = await page(name)
  expect(meta).toEqual({})
  expect(html).not.toContain('Capitol')
  expect(html).toMatch(/authorized|internal business platform/)
})

it.each([['terms', TERMS], ['privacy', PRIVACY]] as const)('%s: switched on, every section shows with the company, address and email', async (name, words) => {
  on = true
  const { html, meta } = await page(name)
  expect(String(meta.title)).toContain(words.title)
  expect(meta.icons).toBe('product icons')
  for (const x of words.sections) expect(html).toContain(x.title)
  expect(html).toContain('Capitol LLC, 4101 Woodbury Terrace NW, Concord, NC 28027. info@')
  expect(html).not.toMatch(/\[|undefined|Roofing/) // no blank left to fill, and no other company's name
})
