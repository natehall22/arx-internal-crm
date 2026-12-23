/** @jest-environment node */
/**
 * The door-sale cancel-by day (16 CFR 429.0(c) business day = every day but Sunday and federal holidays; 429.1(a) "third business
 * day after the date of this transaction"), the transaction day in the COMPANY's zone (March + November DST), and the filled notice.
 */
const brandResult = jest.fn()
jest.mock('@/lib/org-brand', () => ({
  getOrgBrandResult: (...a: unknown[]) => brandResult(...a),
  brandDocument: (b: { legalName: string; name: string; addressLines: string[] }) => ({ legalName: b.legalName, name: b.name, addressLines: b.addressLines }),
}))
let zone = 'America/New_York'
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => zone }))

import { DOOR_SALE_CANCEL_STATEMENT, doorSaleCancelNotice, FTC_NOTICE_PARAGRAPHS, noticeOfCancellation } from '@/lib/contracts/terms'
import { cancelByYmd, federalHolidays, isCancelBusinessDay, longDayLabel } from '@/lib/door-sale-cancel'
import { softWashCancelFacts } from '@/lib/soft-wash-notice'

describe('cancelByYmd: the third business day after the transaction day', () => {
  it.each([
    ['2026-12-21', '2026-12-24', 'Mon → Tue, Wed, Thu'],
    ['2026-12-22', '2026-12-26', 'Christmas Friday skipped; Saturday IS a business day'],
    ['2027-01-08', '2027-01-12', 'Friday → Sat, (Sun skipped), Mon, Tue'],
    ['2027-01-14', '2027-01-19', 'Sunday and Martin Luther King Jr. Day (Jan 18) skipped'],
    ['2026-07-01', '2026-07-07', 'July 4 on a Saturday: observed Friday July 3 AND the Saturday skipped, then Sunday'],
    ['2026-11-25', '2026-11-30', 'Thanksgiving (Nov 26) skipped: Fri, Sat, (Sun), Mon'],
  ])('%s → %s (%s)', (from, to) => {
    expect(cancelByYmd(from)).toBe(to)
  })

  it('Juneteenth on a Saturday (2027): observed Friday and the Saturday both skipped, then Sunday', () => {
    expect(cancelByYmd('2027-06-17')).toBe('2027-06-23') // Mon 21, Tue 22, Wed 23
  })

  it('New Year 2028 on a Saturday: its observed day is Friday Dec 31 2027 (the year before)', () => {
    expect(isCancelBusinessDay('2027-12-31')).toBe(false)
    expect(cancelByYmd('2027-12-29')).toBe('2028-01-04') // Thu 30, (Fri 31, Sat 1, Sun 2), Mon 3, Tue 4
  })

  it('Sundays are never business days; Saturdays are (unless a holiday)', () => {
    expect(isCancelBusinessDay('2026-12-27')).toBe(false)
    expect(isCancelBusinessDay('2026-12-26')).toBe(true)
    expect(isCancelBusinessDay('2026-07-04')).toBe(false)
  })

  it('a sale ON a holiday or a Sunday still counts the next business days only', () => {
    expect(cancelByYmd('2026-12-25')).toBe('2026-12-29') // Sat 26, (Sun 27), Mon 28, Tue 29
    expect(cancelByYmd('2026-12-27')).toBe('2026-12-30') // Sun sale: Mon, Tue, Wed
  })

  it('the federal holiday list has every 5 U.S.C. 6103 day', () => {
    const h = federalHolidays(2027)
    for (const d of ['2027-01-01', '2027-01-18', '2027-02-15', '2027-05-31', '2027-06-19', '2027-06-18', '2027-07-04', '2027-07-05', '2027-09-06', '2027-10-11', '2027-11-11', '2027-11-25', '2027-12-25', '2027-12-24']) expect(h.has(d)).toBe(true)
  })

  it('refuses a malformed day', () => {
    expect(() => cancelByYmd('12/21/2026')).toThrow()
  })
})

describe('softWashCancelFacts: company zone, company brand', () => {
  beforeEach(() => {
    zone = 'America/New_York'
    brandResult.mockResolvedValue({ ok: true, brand: { legalName: 'Clean Co LLC', name: 'Clean Co', addressLines: ['1 Main St', 'Concord, NC 28025'] } })
  })

  it('late evening in the company zone is still that day (the server clock is UTC)', async () => {
    const f = await softWashCancelFacts({} as never, 'org-1', new Date('2026-12-22T03:30:00Z')) // 10:30 pm Dec 21 in New York
    expect(f).toEqual({ transactionDate: '2026-12-21', cancelBy: '2026-12-24', sellerName: 'Clean Co LLC', sellerAddress: ['1 Main St', 'Concord, NC 28025'] })
    zone = 'America/Los_Angeles'
    expect((await softWashCancelFacts({} as never, 'org-1', new Date('2026-12-22T06:30:00Z')))?.transactionDate).toBe('2026-12-21')
  })

  it('DST: March (spring forward) and November (fall back) evenings land on the right day', async () => {
    // 2027-03-14 02:00 EST → EDT. 03:30Z on the 14th is 10:30 pm EST on the 13th.
    expect((await softWashCancelFacts({} as never, 'org-1', new Date('2027-03-14T03:30:00Z')))?.transactionDate).toBe('2027-03-13')
    expect((await softWashCancelFacts({} as never, 'org-1', new Date('2027-03-15T03:30:00Z')))?.transactionDate).toBe('2027-03-14') // 11:30 pm EDT
    // 2026-11-01 02:00 EDT → EST. 04:30Z on Nov 2 is 11:30 pm EST on Nov 1; 03:30Z on Nov 1 is 11:30 pm EDT on Oct 31.
    expect((await softWashCancelFacts({} as never, 'org-1', new Date('2026-11-02T04:30:00Z')))?.transactionDate).toBe('2026-11-01')
    expect((await softWashCancelFacts({} as never, 'org-1', new Date('2026-11-01T03:30:00Z')))?.transactionDate).toBe('2026-10-31')
  })

  it('no brand or no office address = no notice (a door sale is not signed without the seller and where to send it)', async () => {
    brandResult.mockResolvedValue({ ok: false, brand: {} })
    expect(await softWashCancelFacts({} as never, 'org-1')).toBeNull()
    brandResult.mockResolvedValue({ ok: true, brand: { legalName: 'Clean Co LLC', name: 'Clean Co', addressLines: [] } })
    expect(await softWashCancelFacts({} as never, 'org-1')).toBeNull()
  })
})

describe('the notice text is single-sourced', () => {
  it('fills the FTC wording, seller and deadline', () => {
    const n = doorSaleCancelNotice({ transactionDate: '2026-12-21', cancelBy: '2026-12-24', sellerName: 'Clean Co LLC', sellerAddress: ['1 Main St'] })
    expect(n.title).toBe('Notice of Cancellation')
    expect(n.transactionDate).toBe(longDayLabel('2026-12-21'))
    expect(n.paragraphs).toEqual([...FTC_NOTICE_PARAGRAPHS])
    expect(n.seller).toEqual(['Clean Co LLC', '1 Main St'])
    expect(n.deadlineLine).toBe('NOT LATER THAN MIDNIGHT OF Thursday, December 24, 2026')
    expect(DOOR_SALE_CANCEL_STATEMENT).toMatch(/^You, the buyer, may cancel this transaction at any time prior to midnight of the third business day/)
  })

  it('the installation agreement notice prints the same paragraphs it always did', () => {
    const body = noticeOfCancellation('2026-12-21T15:00:00Z', { legalName: 'Co LLC', addressLines: ['1 Main St'] }, 'America/New_York').body
    expect(body.startsWith(FTC_NOTICE_PARAGRAPHS.join('\n\n'))).toBe(true)
    expect(body).toContain('within THREE BUSINESS DAYS from the above date.')
  })
})
