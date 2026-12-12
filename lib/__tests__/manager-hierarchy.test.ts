import { collectDescendants } from '@/lib/manager-hierarchy'

const map = (pairs: Array<[string, string | null]>) => new Map<string, string | null>(pairs)

describe('collectDescendants', () => {
  it('direct and indirect reports, not peers or bosses', () => {
    const m = map([['boss', null], ['mgr', 'boss'], ['a', 'mgr'], ['b', 'mgr'], ['c', 'a'], ['peer', 'boss']])
    expect(Array.from(collectDescendants('mgr', m)).sort()).toEqual(['a', 'b', 'c'])
    expect(collectDescendants('c', m).size).toBe(0)
  })

  it('a cycle terminates (each person once); a cycle back to the root can include the root', () => {
    const m = map([['a', 'c'], ['b', 'a'], ['c', 'b'], ['d', 'b']])
    expect(Array.from(collectDescendants('a', m)).sort()).toEqual(['a', 'b', 'c', 'd'])
  })

  it('a deep chain with a cycle at the bottom stops, and maxDepth caps the levels followed', () => {
    const pairs: Array<[string, string | null]> = [['u0', null]]
    for (let i = 1; i <= 500; i++) pairs.push([`u${i}`, `u${i - 1}`])
    pairs[1] = ['u1', 'u500'] // u0 → … and u500 → u1 closes a 500-long loop under u0's line
    pairs.push(['top', null], ['u0x', 'top'])
    const m = map(pairs)
    expect(collectDescendants('u1', m).size).toBe(500) // u2..u500 + u1 itself via the loop
    expect(collectDescendants('u1', m, 24).size).toBe(24)
  })
})
