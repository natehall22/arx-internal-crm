import { DAILY_QUOTES, isBibleQuote, QUOTE_STRIDE, quoteForDay, VERSE_PLACES } from '@/lib/daily-quotes'

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)

describe('daily quotes list (owner accuracy rules, 2026-12-18)', () => {
  it('has at least 400 entries, so no repeat for well over a year', () => {
    expect(DAILY_QUOTES.length).toBeGreaterThanOrEqual(400)
  })

  it('has no duplicate quotes (ignoring case and punctuation)', () => {
    const seen = new Map<string, number>()
    const dupes: string[] = []
    DAILY_QUOTES.forEach((q, i) => {
      const k = norm(q.text)
      if (seen.has(k)) dupes.push(q.text)
      seen.set(k, i)
    })
    expect(dupes).toEqual([])
  })

  it('gives every entry text, and an author unless it is a verse, at most 30 words', () => {
    for (const q of DAILY_QUOTES) {
      expect(q.text.trim()).not.toBe('')
      if (!isBibleQuote(q)) expect(q.author!.trim()).not.toBe('')
      expect(q.text.trim().split(/\s+/).length).toBeLessThanOrEqual(30)
    }
  })

  it('verses are modern English and carry no reference (Nathan, 2026-12-27)', () => {
    const verses = DAILY_QUOTES.filter(isBibleQuote)
    expect(verses).toHaveLength(VERSE_PLACES.length)
    for (const place of VERSE_PLACES) expect(place).toMatch(/^(\d )?[A-Z][a-z]+ \d+:\d+(–\d+)?$/)
    for (const v of verses) {
      expect(Object.keys(v)).toEqual(['text'])
      expect(v.text).not.toMatch(/\b(thee|thou|thy|thine|ye|unto|hath|doth|shalt|wilt|saith|\w{3,}eth)\b/i)
      expect(v.text).not.toMatch(/\d/)
    }
  })

  it('keeps Bible verses a balanced share (25–35%)', () => {
    const share = DAILY_QUOTES.filter(isBibleQuote).length / DAILY_QUOTES.length
    expect(share).toBeGreaterThanOrEqual(0.25)
    expect(share).toBeLessThanOrEqual(0.35)
  })

  it('steps by a stride coprime with the length, so every entry is used before any repeats', () => {
    expect(gcd(QUOTE_STRIDE, DAILY_QUOTES.length)).toBe(1)
    const seen = new Set<string>()
    const start = Date.parse('2026-12-18T12:00:00Z')
    for (let d = 0; d < DAILY_QUOTES.length; d++) seen.add(quoteForDay(new Date(start + d * 86_400_000).toISOString().slice(0, 10)).text)
    expect(seen.size).toBe(DAILY_QUOTES.length)
  })

  it('gives everyone the same quote on a day and a different one the next day', () => {
    expect(quoteForDay('2026-12-18')).toBe(quoteForDay('2026-12-18'))
    expect(quoteForDay('2026-12-19').text).not.toBe(quoteForDay('2026-12-18').text)
    expect(quoteForDay('not a date')).toBeDefined()
  })
})
