import { fetchSuggestions, resolveSuggestion } from '@/lib/places-client'

jest.mock('@/lib/google-maps-client', () => ({ loadPlacesLibrary: jest.fn().mockResolvedValue(undefined) }))

const w = window as unknown as { google?: unknown }
afterEach(() => {
  delete w.google
})

describe('places-client', () => {
  it('maps new-API suggestions and asks for US results', async () => {
    const fetchAutocompleteSuggestions = jest.fn().mockResolvedValue({
      suggestions: [{ placePrediction: { placeId: 'a', text: { text: '1 A St, B, NC, USA' }, mainText: { text: '1 A St' }, secondaryText: { text: 'B, NC' }, toPlace: jest.fn() } }, { queryPrediction: {} }],
    })
    w.google = { maps: { places: { AutocompleteSuggestion: { fetchAutocompleteSuggestions } } } }
    const out = await fetchSuggestions('1 A', { token: 't', bias: { lat: 1, lng: 2 } })
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ main: '1 A St', secondary: 'B, NC' })
    expect(fetchAutocompleteSuggestions.mock.calls[0][0]).toMatchObject({ includedRegionCodes: ['us'], sessionToken: 't', locationBias: { center: { lat: 1, lng: 2 } } })
  })

  it('falls back to the legacy service when the new API is refused, and reads details from it', async () => {
    const getPlacePredictions = jest.fn((_req, cb) => cb([{ place_id: 'z', description: '9 Oak Ave, Concord, NC, USA', structured_formatting: { main_text: '9 Oak Ave', secondary_text: 'Concord, NC' } }], 'OK'))
    const getDetails = jest.fn((_req, cb) =>
      cb({ address_components: [{ types: ['street_number'], long_name: '9', short_name: '9' }, { types: ['route'], long_name: 'Oak Ave', short_name: 'Oak Ave' }], formatted_address: '9 Oak Ave, Concord, NC 28025, USA', geometry: { location: { lat: () => 35, lng: () => -80 } } }, 'OK')
    )
    w.google = {
      maps: {
        places: {
          AutocompleteSuggestion: { fetchAutocompleteSuggestions: jest.fn().mockRejectedValue(new Error('REQUEST_DENIED')) },
          AutocompleteService: jest.fn(() => ({ getPlacePredictions })),
          PlacesService: jest.fn(() => ({ getDetails })),
        },
      },
    }
    const out = await fetchSuggestions('9 Oak', { token: null })
    expect(getPlacePredictions.mock.calls[0][0]).toMatchObject({ componentRestrictions: { country: 'us' } })
    expect(out[0].main).toBe('9 Oak Ave')
    const p = await resolveSuggestion(out[0], null)
    expect(p).toMatchObject({ street: '9 Oak Ave', formatted: '9 Oak Ave, Concord, NC 28025', lat: 35, lng: -80 })
  })

  it('rejects when Google offers neither service (the box stays plain)', async () => {
    w.google = { maps: { places: {} } }
    await expect(fetchSuggestions('1 A St', { token: null })).rejects.toThrow()
  })
})
