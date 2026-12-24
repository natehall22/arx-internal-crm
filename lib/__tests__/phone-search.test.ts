import { holdsPhone, phonePattern, phoneQuery } from '@/lib/phone-search'

const stored = ['(704) 555-0142', '704-555-0142', '7045550142', '+17045550142', '704.555.0142']
const typed = ['7045550142', '(704) 555-0142', '704-555', '555 0142', '1 (704) 555-0142', '+1704555']

test('any way of typing a number finds any way of storing it', () => {
  for (const s of stored) {
    for (const t of typed) {
      expect([t, s, holdsPhone(`Pat Roe ${s} pat@example.com`, phoneQuery(t))]).toEqual([t, s, true])
      expect(new RegExp(phonePattern(phoneQuery(t))).test(s)).toBe(true)
    }
  }
})

test('words, short numbers and other numbers do not count as a phone', () => {
  expect(phoneQuery('12')).toBe('')
  expect(phoneQuery('9917 Brigstock')).toBe('')
  expect(holdsPhone('(704) 555-0142', phoneQuery('999'))).toBe(false)
})
