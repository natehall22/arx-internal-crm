/**
 * Which agreements the portal lists (display only, never changes contract data; staff still see everything).
 * An unsigned agreement whose link has expired is hidden when (a) it is for $0, or (b) a signed agreement for the same deal (or the same
 * address) was made on or after it: "contact us for a new one" would be wrong for a paper that was replaced. An expired one that is NOT
 * superseded still shows, so the customer knows to call.
 */
export type ContractListRow = { id: string; opportunityId: string | null; address: string; totalCents: number; state: 'to_sign' | 'link_expired' | 'signed'; createdAt: string }

const addr = (v: string): string => v.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

export function hideStaleContracts<T extends ContractListRow>(list: readonly T[]): T[] {
  const signed = list.filter((c) => c.state === 'signed')
  return list.filter((c) => {
    if (c.state !== 'link_expired') return true
    if (c.totalCents === 0) return false
    const superseded = signed.some((s) => s.createdAt >= c.createdAt && ((!!c.opportunityId && s.opportunityId === c.opportunityId) || (!!addr(c.address) && addr(s.address) === addr(c.address))))
    return !superseded
  })
}
