import { loadedForm, pinPatch } from '@/components/customer-file/PropertiesCard'
import type { Property } from '@/lib/properties'

const prop = { id: 'p', customer_id: 'c', label: null, community: null, lot: null, address_line1: '1 Oak Ln', address_line2: null, city: 'Concord', state: 'NC', zip: '28025', address_text: '1 Oak Ln, Concord, NC 28025', lat: 35, lng: -80, notes: null, access_notes: null } as unknown as Property

describe('pinPatch', () => {
  it('sends nothing while the loaded address is untouched', () => {
    expect(pinPatch(loadedForm(prop))).toEqual({})
  })
  it('clears the stored pin when any address part is edited by hand', () => {
    const f = loadedForm(prop)
    for (const k of ['address_line1', 'address_line2', 'city', 'state', 'zip'] as const) {
      expect(pinPatch({ ...f, [k]: 'x' })).toEqual({ lat: null, lng: null })
    }
  })
  it('sends the picked pin while the address still matches the pick', () => {
    const f = loadedForm(prop)
    expect(pinPatch({ ...f, lat: 36, lng: -81 })).toEqual({ lat: 36, lng: -81 })
  })
  it('clears the pin when the address changes after a pick', () => {
    const f = { ...loadedForm(prop), lat: 36, lng: -81 }
    expect(pinPatch({ ...f, zip: '28027' })).toEqual({ lat: null, lng: null })
  })
})
