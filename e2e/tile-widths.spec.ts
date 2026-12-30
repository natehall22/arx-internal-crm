import { expect, test, type Page } from '@playwright/test'

/**
 * Number tiles and filter rows fit the width they HAVE (owner, 2026-12-29: "words running over"). With the side menu and the record
 * panel a 1280px window leaves about 450px: no two tiles may overlap, nothing in a tile may be cut, and no filter's chosen words
 * may be cut or pushed off the page.
 */

async function mock(page: Page) {
  await page.route('http://127.0.0.1:9/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
  await page.route('**/api/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }))
  await page.route('**/api/me/effective-permissions', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ role: 'owner', fullAccess: true, permissions: [] }) }))
}

/** Every problem found, in words. */
function problems(page: Page) {
  return page.evaluate(() => {
    const bad: string[] = []
    const shown = (el: Element) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'
    for (const row of Array.from(document.querySelectorAll('[data-testid="filter-tiles"], [data-testid="stat-grid"]')).filter(shown)) {
      const tiles = Array.from(row.children).filter(shown)
      const boxes = tiles.map((t) => t.getBoundingClientRect())
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const [a, b] = [boxes[i], boxes[j]]
          if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) bad.push(`tiles ${i} and ${j} overlap`)
        }
        // Anything drawn past its own tile's edge (a number, a graph, a label).
        for (const el of Array.from(tiles[i].querySelectorAll('span, p, button, div')).filter(shown)) {
          if (el.closest('.sr-only')) continue
          const r = el.getBoundingClientRect()
          if (r.width > 1 && (r.right > boxes[i].right + 1 || r.left < boxes[i].left - 1)) bad.push(`tile ${i}: "${el.textContent?.trim().slice(0, 30)}" runs past its edge`)
        }
      }
    }
    const ctx = document.createElement('canvas').getContext('2d')!
    for (const select of Array.from(document.querySelectorAll<HTMLSelectElement>('main select')).filter(shown)) {
      const style = getComputedStyle(select)
      ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
      const text = select.selectedOptions[0]?.textContent ?? ''
      const room = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      if (ctx.measureText(text).width > room + 1) bad.push(`filter "${text}" is cut`)
      const main = select.closest('main')!.getBoundingClientRect()
      if (select.getBoundingClientRect().right > main.right + 1) bad.push(`filter "${text}" is off the page`)
    }
    const over = document.documentElement.scrollWidth - window.innerWidth
    // Says by how much and what sticks out: this has failed on the CI build only.
    if (over > 1) bad.push(`the page scrolls sideways by ${over}px: ${Array.from(document.querySelectorAll<HTMLElement>('body *')).filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1).slice(0, 8).map((el) => `${el.tagName}.${el.getAttribute('class')?.slice(0, 60)} right=${Math.round(el.getBoundingClientRect().right)} "${el.textContent?.trim().slice(0, 30)}"`).join(' | ')}`)
    return Array.from(new Set(bad))
  })
}

const BOARDS = [
  { name: 'projects', path: '/dev-harness/ops-board-demo', first: 'demo-2' },
  { name: 'projects-long-names-and-money', path: '/dev-harness/ops-board-long', first: 'job-2' },
]

test.describe('computer widths', () => {
  test.use({ isMobile: false, hasTouch: false })
  // One engine is enough for a computer layout.
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'pixel-7', 'computer layout, run once'))

  for (const width of [1152, 1280, 1440]) {
    for (const board of BOARDS) {
      test(`${board.name} with the record panel open at ${width}`, async ({ page }) => {
        await mock(page)
        await page.setViewportSize({ width, height: 900 })
        await page.goto(`${board.path}?open=${board.first}`)
        await page.locator('[data-testid="filter-tiles"]').waitFor()
        await expect(page.locator('[data-testid="side-panel"]')).toBeVisible()
        await page.waitForTimeout(300)
        expect(await problems(page)).toEqual([])
      })
    }
  }

  // Plain grids and filter rows at content widths from a small phone to a wide screen.
  for (const screen of ['ops-board-demo', 'projects', 'dashboard-cards', 'dashboard-role-ops', 'opportunities']) {
    test(`${screen}: tiles never collide at any width`, async ({ page }) => {
      await mock(page)
      await page.setViewportSize({ width: 1400, height: 900 })
      await page.goto(`/dev-harness/${screen}`)
      await page.locator('[data-testid="filter-tiles"], [data-testid="stat-grid"]').first().waitFor()
      for (const width of [320, 480, 640, 760, 900, 1024, 1152, 1280, 1400]) {
        await page.setViewportSize({ width, height: 900 })
        await page.waitForTimeout(150)
        expect({ width, found: await problems(page) }).toEqual({ width, found: [] })
      }
      // The record panel's squeeze: a computer window whose page has only this much room.
      for (const room of [450, 620, 800]) {
        await page.setViewportSize({ width: 1280, height: 900 })
        // The panel squeezes the page the same way: padding on the right of the body (the menu takes 240px on the left).
        await page.addStyleTag({ content: `html body { padding-right: ${1280 - 240 - room}px !important; }` })
        await page.waitForTimeout(150)
        expect({ room, found: await problems(page) }).toEqual({ room, found: [] })
      }
    })
  }
})

test('phone: tiles and filters still fit', async ({ page }) => {
  await mock(page)
  await page.goto('/dev-harness/ops-board-demo')
  await page.locator('[data-testid="filter-tiles"]').waitFor()
  const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }))
  expect(widths.scroll).toBeLessThanOrEqual(widths.inner)
})
