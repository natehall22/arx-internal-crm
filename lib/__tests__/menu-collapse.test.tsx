/**
 * @jest-environment jsdom
 */
/** Collapsible menu sections (lib/menu-collapse.ts, components/NavGroups.tsx). */
import { fireEvent, render, screen } from '@testing-library/react'

import NavGroups, { useMenuOpen } from '@/components/NavGroups'
import { menuKey } from '@/lib/menu-collapse'
import type { MenuGroup, MenuGroupId } from '@/lib/nav-config'

const group = (id: MenuGroupId, label: string | null, n: number): MenuGroup => ({ id, label, items: Array.from({ length: n }, (_, i) => ({ key: `${id}${i}`, href: `/${id}/${i}`, label: `${id} page ${i}` })) })
const GROUPS = [group('top', null, 2), group('sell', 'Sell', 6), group('run', 'Run', 4), group('money', 'Money', 2)]

function Menu({ path, active, groups = GROUPS }: { path: string; active: MenuGroupId | null; groups?: MenuGroup[] }) {
  const menu = useMenuOpen(path, active)
  return <NavGroups groups={groups} currentHref={path} menu={menu} classes={{ group: '', header: '' }} renderItem={(i) => <a key={i.href} href={i.href}>{i.label}</a>} />
}
const header = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) })
const expanded = (name: string) => header(name).getAttribute('aria-expanded')

beforeEach(() => {
  window.localStorage.clear()
  document.documentElement.setAttribute('data-uid', 'u1')
})
afterEach(() => jest.restoreAllMocks())

it('first visit: only the current page section is open; closed headers carry a count', () => {
  render(<Menu path="/run/1" active="run" />)
  expect(expanded('Run')).toBe('true')
  expect(header('Run').textContent).toBe('Run')
  expect(expanded('Sell')).toBe('false')
  expect(header('Sell').textContent).toBe('Sell · 6')
})

it('the button controls its list, and closed rows are invisible (out of the tab order)', () => {
  render(<Menu path="/today" active={null} />)
  const list = document.getElementById(header('Sell').getAttribute('aria-controls')!)!
  expect(list.textContent).toContain('sell page 0')
  expect(list.className).toContain('invisible')
  // A real <button>: Enter and Space click it natively.
  expect(header('Sell').tagName).toBe('BUTTON')
  expect(header('Sell').getAttribute('type')).toBe('button')
  fireEvent.click(header('Sell'))
  expect(expanded('Sell')).toBe('true')
  expect(list.className).not.toContain('invisible')
})

it('does not animate on load, only after a tap', () => {
  render(<Menu path="/sell/0" active="sell" />)
  const list = document.getElementById(header('Sell').getAttribute('aria-controls')!)!
  expect(list.className).not.toContain('transition')
  fireEvent.click(header('Sell'))
  expect(list.className).toContain('motion-reduce:transition-none')
})

it('remembers each person separately', () => {
  const first = render(<Menu path="/today" active={null} />)
  fireEvent.click(header('Sell'))
  first.unmount()
  const again = render(<Menu path="/today" active={null} />)
  expect(expanded('Sell')).toBe('true')
  again.unmount()
  document.documentElement.setAttribute('data-uid', 'u2')
  render(<Menu path="/today" active={null} />)
  expect(expanded('Sell')).toBe('false')
  expect(window.localStorage.getItem(menuKey('u2'))).toBeNull()
})

it('a section opened by visiting a page is shown, not remembered: elsewhere it is closed again', () => {
  const first = render(<Menu path="/sell/0" active="sell" />)
  expect(expanded('Sell')).toBe('true')
  fireEvent.click(header('Run'))
  expect(JSON.parse(window.localStorage.getItem(menuKey('u1'))!)).toEqual({ run: true })
  first.unmount()
  render(<Menu path="/today" active={null} />)
  expect(expanded('Sell')).toBe('false')
  expect(expanded('Run')).toBe('true')
})

it('what the old key saved (visits, not choices) is ignored: everything starts closed', () => {
  window.localStorage.setItem('capitol-menu:u1', JSON.stringify({ sell: true, run: true }))
  render(<Menu path="/today" active={null} />)
  expect(expanded('Sell')).toBe('false')
  expect(expanded('Run')).toBe('false')
})

it('visiting a page opens its section, even one closed before; a closed current section stays closed until then', () => {
  window.localStorage.setItem(menuKey('u1'), JSON.stringify({ sell: false, run: true }))
  const view = render(<Menu path="/sell/0" active="sell" />)
  expect(expanded('Sell')).toBe('true')
  expect(expanded('Run')).toBe('true')
  fireEvent.click(header('Sell'))
  view.rerender(<Menu path="/sell/0" active="sell" />)
  expect(expanded('Sell')).toBe('false')
  view.rerender(<Menu path="/sell/1" active="sell" />)
  expect(expanded('Sell')).toBe('true')
})

it('opens the section once permissions arrive (unknown at first)', () => {
  const view = render(<Menu path="/run/0" active={null} />)
  expect(expanded('Run')).toBe('false')
  view.rerender(<Menu path="/run/0" active="run" />)
  expect(expanded('Run')).toBe('true')
})

it('blocked or broken storage = the defaults, and taps still work', () => {
  jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
  render(<Menu path="/run/0" active="run" />)
  expect(expanded('Run')).toBe('true')
  expect(expanded('Sell')).toBe('false')
  fireEvent.click(header('Sell'))
  expect(expanded('Sell')).toBe('true')
})

it('a closed section holding the current page is marked on its header; open or elsewhere is not', () => {
  render(<Menu path="/sell/0" active="sell" />)
  const marked = () => Array.from(document.querySelectorAll('[data-here]')).map((d) => d.closest('button')!.textContent)
  expect(marked()).toEqual([])
  fireEvent.click(header('Sell'))
  expect(marked()).toEqual(['Sell · 6, has the current page'])
  expect(header('Sell').className).toContain('font-extrabold')
  expect(header('Run').className).not.toContain('font-extrabold')
})

it('small menus start closed too: two pages, or the only named group; unnamed rows always show', () => {
  const view = render(<Menu path="/today" active={null} />)
  expect(expanded('Money')).toBe('false')
  expect(screen.getByText('money page 0').closest('.invisible')).not.toBeNull()
  expect(screen.getByText('top page 0').closest('.invisible')).toBeNull()
  view.unmount()
  render(<Menu path="/today" active={null} groups={[group('top', null, 2), group('run', 'Run', 1)]} />)
  expect(expanded('Run')).toBe('false')
})
