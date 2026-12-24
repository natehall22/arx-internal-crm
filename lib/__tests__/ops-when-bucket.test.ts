import { whenBucket, whenLabels, workClock } from '@/lib/ops-groups'

describe('when the work is booked', () => {
  // Wednesday Dec 23 2026 in New York: weeks run Monday to Sunday.
  const clock = workClock(new Date('2026-12-23T15:00:00Z'), 'America/New_York')
  it.each([
    [null, 'none'], ['2026-12-22', 'past'], ['2026-12-23', 'w0'], ['2026-12-27', 'w0'], ['2026-12-28', 'w1'],
    ['2027-01-04', 'w2'], ['2027-01-11', 'w3'], ['2027-01-18', 'later'],
  ])('%s is %s', (day, bucket) => expect(whenBucket(day, clock)).toBe(bucket))
  it('names the further weeks by their Monday', () => expect(whenLabels(clock).w2.long).toBe('Week of Jan 4'))
})
