/** The ONE helper for typed text in PostgREST filter strings (lib/postgrest-quote.ts), and the callers moved onto it. */
import { readFileSync } from 'fs'
import { join } from 'path'

import { ilikeContains, postgrestQuoted } from '@/lib/postgrest-quote'

describe('postgrestQuoted', () => {
  it('wraps in quotes and escapes quotes and backslashes', () => {
    expect(postgrestQuoted('Sprinkler zones')).toBe('"Sprinkler zones"')
    expect(postgrestQuoted('a"b\\c')).toBe('"a\\"b\\\\c"')
  })
})

describe('ilikeContains', () => {
  it('wraps the term in quoted %…% so it is a substring match', () => {
    expect(ilikeContains('9917 Brigstock Ct')).toBe('"%9917 Brigstock Ct%"')
  })

  it('quotes rather than escapes commas and parens, which or() splits on', () => {
    expect(ilikeContains('Smith, John')).toBe('"%Smith, John%"')
    expect(ilikeContains('Shay (rental)')).toBe('"%Shay (rental)%"')
  })

  it('strips LIKE wildcards instead of escaping them, since \\% is not honoured', () => {
    expect(ilikeContains('100%')).toBe('"%100 %"')
    expect(ilikeContains('a_b')).toBe('"%a b%"')
    // A lone % must not survive as a match-all wildcard.
    expect(ilikeContains('%')).not.toContain('%%%')
  })

  it('escapes quotes and backslashes so the value cannot break out of its quoting', () => {
    expect(ilikeContains('say "hi"')).toBe('"%say \\"hi\\"%"')
    expect(ilikeContains('a\\b')).toBe('"%a\\\\b%"')
  })

  it('escapes a trailing backslash that would otherwise consume the closing quote', () => {
    expect(ilikeContains('a\\')).toBe('"%a\\\\%"')
  })

  it('cannot inject an extra or() operand by closing the quoted value', () => {
    // Unescaped, this reached PostgREST as a real filter and errored on `status`.
    const value = ilikeContains('x",status.eq.paid,name.ilike."y')
    expect(value).toBe('"%x\\",status.eq.paid,name.ilike.\\"y%"')
    // Exactly two unescaped quotes remain: the wrapping pair.
    expect(value.match(/(?<!\\)"/g)).toHaveLength(2)
  })
})

describe('typed text reaches .or() only through the helper', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
  it.each([
    ['app/api/leads/route.ts', 'ilikeContains(search)'],
    ['app/api/referrals/route.ts', 'ilikeContains(query)'],
    ['app/api/referrals/from-customer/route.ts', 'postgrestQuoted(customerId)'],
    ['app/api/referrals/link-search/route.ts', 'ilikeContains(query)'],
    ['app/api/referrals/referrer-search/route.ts', 'ilikeContains(q)'],
  ])('%s', (file, call) => {
    const src = read(file)
    expect(src).toContain(call)
    // no raw `%${…}%` or `.eq.${customerId}` left in an or() filter
    expect(src).not.toMatch(/\.or\(`[^`]*%\$\{/)
    expect(src).not.toMatch(/\.eq\.\$\{customerId\}/)
  })
})
