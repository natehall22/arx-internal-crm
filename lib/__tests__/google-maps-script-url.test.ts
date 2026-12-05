import { MAPS_LIBRARIES, MAPS_VERSION, mapsScriptUrl } from '@/lib/google-maps-client'

describe('the one Maps script', () => {
  it('asks for drawing, geometry and places on the pinned build the roof measure and territories screens use', () => {
    const url = new URL(mapsScriptUrl('k e y'))
    expect(url.searchParams.get('libraries')).toBe('drawing,geometry,places')
    expect(url.searchParams.get('v')).toBe('3.64')
    expect(url.searchParams.get('key')).toBe('k e y')
    expect([MAPS_LIBRARIES, MAPS_VERSION]).toEqual(['drawing,geometry,places', '3.64'])
  })
})
