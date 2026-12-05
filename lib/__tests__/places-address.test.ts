import { parsePlaceAddress, singleLine, stripCountry, unitLabel } from '@/lib/places-address'

const c = (type: string, long: string, short = long) => ({ types: [type], longText: long, shortText: short })

describe('parsePlaceAddress', () => {
  it('reads a Places (New) result', () => {
    const p = parsePlaceAddress(
      [c('street_number', '123'), c('route', 'Main Street', 'Main St'), c('locality', 'Concord'), c('administrative_area_level_1', 'North Carolina', 'NC'), c('postal_code', '28025'), c('country', 'United States', 'US')],
      { formattedAddress: '123 Main St, Concord, NC 28025, USA', location: { lat: 35.4, lng: -80.6 } }
    )
    expect(p).toMatchObject({ street: '123 Main Street', unit: '', city: 'Concord', state: 'NC', zip: '28025', zip4: '', formatted: '123 Main St, Concord, NC 28025', lat: 35.4, lng: -80.6 })
  })

  it('reads the legacy shape', () => {
    const p = parsePlaceAddress([
      { types: ['street_number'], long_name: '9', short_name: '9' },
      { types: ['route'], long_name: 'Oak Ave', short_name: 'Oak Ave' },
      { types: ['locality'], long_name: 'Kannapolis', short_name: 'Kannapolis' },
      { types: ['administrative_area_level_1'], long_name: 'North Carolina', short_name: 'NC' },
      { types: ['postal_code'], long_name: '28081', short_name: '28081' },
    ])
    expect(p).toMatchObject({ street: '9 Oak Ave', city: 'Kannapolis', state: 'NC', zip: '28081', lat: null, lng: null })
  })

  it('has no street number (a new lot): the road alone, no invented number', () => {
    const p = parsePlaceAddress([c('route', 'Brigstock Ln'), c('locality', 'Concord'), c('administrative_area_level_1', 'North Carolina', 'NC')])
    expect(p.street).toBe('Brigstock Ln')
    expect(p.zip).toBe('')
  })

  it('falls back to a premise name when there is no road', () => {
    expect(parsePlaceAddress([c('premise', 'Lot 14')]).street).toBe('Lot 14')
  })

  it('keeps the unit apart and labels a bare number', () => {
    const p = parsePlaceAddress([c('street_number', '5'), c('route', 'Elm St'), c('subpremise', '4')])
    expect(p.street).toBe('5 Elm St')
    expect(p.unit).toBe('Unit 4')
    expect(unitLabel('Apt 2B')).toBe('Apt 2B')
    expect(unitLabel('#B')).toBe('#B')
    expect(unitLabel('')).toBe('')
  })

  it('splits ZIP+4: the form gets five digits', () => {
    const p = parsePlaceAddress([c('postal_code', '28025'), c('postal_code_suffix', '1234')])
    expect(p.zip).toBe('28025')
    expect(p.zip4).toBe('1234')
    expect(parsePlaceAddress([c('postal_code', '28025-1234')]).zip).toBe('28025')
  })

  it('leaves a bad ZIP, missing parts and null input blank', () => {
    expect(parsePlaceAddress([c('postal_code', 'ABC')]).zip).toBe('')
    expect(parsePlaceAddress(null)).toMatchObject({ street: '', city: '', state: '', zip: '', formatted: '', lat: null, lng: null })
  })

  it('uses another locality type when there is no locality', () => {
    expect(parsePlaceAddress([c('sublocality_level_1', 'Brooklyn')]).city).toBe('Brooklyn')
    expect(parsePlaceAddress([c('postal_town', 'Slough')]).city).toBe('Slough')
  })

  it('drops a half coordinate', () => {
    expect(parsePlaceAddress([], { location: { lat: 1, lng: NaN } })).toMatchObject({ lat: null, lng: null })
  })
})

describe('singleLine / stripCountry', () => {
  it('strips the country', () => {
    expect(stripCountry('1 A St, B, NC 28025, USA')).toBe('1 A St, B, NC 28025')
    expect(stripCountry('1 A St, B, NC 28025, United States')).toBe('1 A St, B, NC 28025')
  })
  it('builds a line from the parts when Google gave no text', () => {
    const p = parsePlaceAddress([c('street_number', '5'), c('route', 'Elm St'), c('subpremise', '4'), c('locality', 'Concord'), c('administrative_area_level_1', 'North Carolina', 'NC'), c('postal_code', '28025')])
    expect(singleLine(p)).toBe('5 Elm St Unit 4, Concord, NC 28025')
  })
})
