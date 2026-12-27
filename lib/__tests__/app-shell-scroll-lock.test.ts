import { readFileSync } from 'fs'
import { join } from 'path'

// A pop-up's scroll lock injects `body[data-scroll-locked] { padding-left: 0 }` (specificity 0,1,1) after our styles. The room for the
// sidebar has to outrank it, or every page slides under the menu while the pop-up is open.
const css = readFileSync(join(process.cwd(), 'app/globals.css'), 'utf8')

it('the sidebar room outranks the scroll lock, on screen and in print', () => {
  expect(css).toMatch(/html body\.has-app-shell \{ padding-left: 15rem; \}/)
  expect(css).toMatch(/html body\.has-app-shell \{ padding: 0; \}/)
  // A weaker copy would be dead or would bring the jump back.
  expect(css).not.toMatch(/^\s*body\.has-app-shell \{ padding(-left)?:/m)
})
