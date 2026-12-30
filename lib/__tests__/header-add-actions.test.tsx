import { render } from '@testing-library/react'

import ScrollToSection, { HOLD_MS } from '@/components/customer-file/ScrollToSection'
import { mayStartDeal } from '@/lib/customer-file/abilities'

jest.mock('react', () => ({ ...jest.requireActual('react'), cache: <F,>(f: F) => f }))
jest.mock('@/lib/auth', () => ({ requireAuth: jest.fn() }))
jest.mock('@/lib/customer-file/customer-access', () => ({ customerAccessFor: jest.fn() }))
jest.mock('@/lib/signing/access', () => ({ maySendForms: jest.fn() }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: jest.fn() }))

const owner = { ownerLike: true, managerLike: false, jobBoard: false, fieldRoleLike: false }

describe('mayStartDeal (one rule for the deal page and the no-deal page)', () => {
  it('company-wide viewers who may edit the customer', () => {
    expect(mayStartDeal(owner, true, 'owner')).toBe(true)
    expect(mayStartDeal({ ...owner, ownerLike: false, managerLike: true }, true, 'manager')).toBe(true)
    expect(mayStartDeal({ ...owner, ownerLike: false, jobBoard: true }, true, 'operations')).toBe(true)
  })
  it('never without customer edit, never a field role, never a rep-like role, never a non-company-wide viewer', () => {
    expect(mayStartDeal(owner, false, 'owner')).toBe(false)
    expect(mayStartDeal({ ...owner, fieldRoleLike: true }, true, 'owner')).toBe(false)
    expect(mayStartDeal(owner, true, 'sales_rep')).toBe(false)
    expect(mayStartDeal({ ownerLike: false, managerLike: false, jobBoard: false, fieldRoleLike: false }, true, 'estimator')).toBe(false)
  })
})

describe('ScrollToSection', () => {
  beforeEach(() => { document.body.innerHTML = '<section id="sec-overview"></section><div id="properties"></div>' })
  it('a #hash that exists on the page wins over the section top', () => {
    const sec = document.getElementById('sec-overview')!, card = document.getElementById('properties')!
    sec.scrollIntoView = jest.fn(); card.scrollIntoView = jest.fn()
    window.location.hash = '#properties'
    render(<ScrollToSection id="sec-overview" />)
    expect(card.scrollIntoView).toHaveBeenCalledTimes(1)
    expect(sec.scrollIntoView).not.toHaveBeenCalled()
  })
  it('a malformed hash does not throw', () => {
    const sec = document.getElementById('sec-overview')!
    sec.scrollIntoView = jest.fn()
    window.location.hash = '#%E0'
    expect(() => render(<ScrollToSection id="sec-overview" />)).not.toThrow()
    expect(sec.scrollIntoView).toHaveBeenCalledTimes(1)
  })
  it('no hash (or one that is not on the page): the section, as before', () => {
    const sec = document.getElementById('sec-overview')!
    sec.scrollIntoView = jest.fn()
    window.location.hash = '#nope'
    render(<ScrollToSection id="sec-overview" />)
    expect(sec.scrollIntoView).toHaveBeenCalledTimes(1)
  })
})

describe('ScrollToSection holds its spot while the page above it loads', () => {
  let top = 100
  let scroll: jest.Mock
  const width = window.innerWidth
  beforeEach(() => {
    jest.useFakeTimers()
    top = 100
    document.body.innerHTML = '<section id="sec-sales"></section>'
    const sec = document.getElementById('sec-sales')!
    scroll = jest.fn()
    sec.scrollIntoView = scroll
    sec.getClientRects = () => [{}] as unknown as DOMRectList // drawn: the three seconds start
    sec.getBoundingClientRect = () => ({ top }) as DOMRect
    window.history.replaceState(null, '', '/c/c1/d/d1/sales')
  })
  afterEach(() => { jest.useRealTimers(); window.innerWidth = width; window.history.replaceState(null, '', '/') })

  it.each([['phone', 375], ['desktop', 1440]])('%s: content growing above pulls the spot back up, only when it moved', (_, w) => {
    window.innerWidth = w
    render(<ScrollToSection id="sec-sales" />)
    expect(scroll).toHaveBeenCalledTimes(1)
    jest.advanceTimersByTime(500)
    expect(scroll).toHaveBeenCalledTimes(1)
    top = 580
    jest.advanceTimersByTime(200)
    expect(scroll).toHaveBeenCalledTimes(2)
  })
  it.each(['wheel', 'touchstart', 'pointerdown', 'keydown'])('the person takes over (%s): never pulled back', (type) => {
    render(<ScrollToSection id="sec-sales" />)
    window.dispatchEvent(new Event(type))
    top = 580
    jest.advanceTimersByTime(HOLD_MS)
    expect(scroll).toHaveBeenCalledTimes(1)
  })
  it('lets go after about three seconds', () => {
    render(<ScrollToSection id="sec-sales" />)
    jest.advanceTimersByTime(HOLD_MS)
    top = 580
    jest.advanceTimersByTime(1000)
    expect(scroll).toHaveBeenCalledTimes(1)
  })
  it('a plain open (no spot named) never scrolls', () => {
    window.history.replaceState(null, '', '/c/c1/d/d1?open=sales')
    render(<ScrollToSection />)
    jest.advanceTimersByTime(HOLD_MS)
    expect(scroll).not.toHaveBeenCalled()
  })
  it('a #hash that loads late is still found', () => {
    window.history.replaceState(null, '', '/c/c1/d/d1?open=sales#contract-section')
    render(<ScrollToSection />)
    const late = document.createElement('div')
    late.id = 'contract-section'
    late.scrollIntoView = jest.fn()
    jest.advanceTimersByTime(400)
    document.body.appendChild(late)
    jest.advanceTimersByTime(200)
    expect(late.scrollIntoView).toHaveBeenCalledTimes(1)
  })
  it('a ?fix= address is the highlight’s to scroll: one scroll, no holding', () => {
    window.history.replaceState(null, '', '/c/c1/d/d1/sales?fix=spot&at=unfinished_upload')
    render(<ScrollToSection id="sec-sales" />)
    top = 580
    jest.advanceTimersByTime(HOLD_MS)
    expect(scroll).toHaveBeenCalledTimes(1)
  })
})
