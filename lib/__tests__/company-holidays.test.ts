import { companyHolidays, parseHolidaySettings, readHolidaySettings } from '@/lib/company-holidays'
import { federalHolidays } from '@/lib/door-sale-cancel'

describe('company holidays', () => {
  it('nothing stored = every US federal holiday, observed days included', () => {
    const h = companyHolidays(readHolidaySettings(undefined), '2026-12-01', '2027-01-31')
    expect(h).toMatchObject({ '2026-12-25': 'Christmas Day', '2027-01-01': "New Year's Day", '2027-01-18': 'Martin Luther King Jr. Day' })
    // 2027: July 4 is a Sunday → observed Monday July 5.
    expect(companyHolidays(readHolidaySettings(null), '2027-07-01', '2027-07-10')).toEqual({ '2027-07-04': 'Independence Day', '2027-07-05': 'Independence Day (observed)' })
  })
  it('matches the door-sale federal list (one copy)', () => {
    expect(Object.keys(companyHolidays(readHolidaySettings(null), '2027-01-01', '2027-12-31')).sort()).toEqual(Array.from(federalHolidays(2027)).sort())
  })
  it('owners turn days off and add their own', () => {
    const s = parseHolidaySettings({ off: ['columbus', 'veterans'], extra: [{ date: '2027-10-15', name: 'Company picnic' }] })!
    const h = companyHolidays(s, '2027-10-01', '2027-11-30')
    expect(h['2027-10-11']).toBeUndefined()
    expect(h['2027-11-11']).toBeUndefined()
    expect(h['2027-10-15']).toBe('Company picnic')
    expect(h['2027-11-25']).toBe('Thanksgiving Day')
  })
  it('refuses bad input', () => {
    expect(parseHolidaySettings({ off: ['nope'], extra: [] })).toBeNull()
    expect(parseHolidaySettings({ off: [], extra: [{ date: '12/25', name: 'x' }] })).toBeNull()
    expect(parseHolidaySettings({ off: [], extra: [{ date: '2027-01-02', name: '' }] })).toBeNull()
    expect(parseHolidaySettings(null)).toBeNull()
  })
})
