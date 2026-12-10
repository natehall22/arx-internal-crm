import { render } from '@testing-library/react'

import ScrollToSection from '@/components/customer-file/ScrollToSection'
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
