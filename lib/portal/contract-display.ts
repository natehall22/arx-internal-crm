/**
 * Which agreements the portal lists (display only, never changes contract data; staff still see everything).
 * An unsigned agreement whose link has expired is hidden when (a) it is for $0, or (b) a signed agreement for the SAME DEAL was made on or after it (never matched by address: a gutter and a roof agreement at one address are different deals): "contact us for a new one" would be wrong for a paper that was replaced. An expired one that is NOT
 * superseded still shows, so the customer knows to call.
 */
export type ContractListRow = { id: string; opportunityId: string | null; address: string; totalCents: number; state: 'to_sign' | 'link_expired' | 'signed'; createdAt: string }

export function hideStaleContracts<T extends ContractListRow>(list: readonly T[]): T[] {
  const signed = list.filter((c) => c.state === 'signed')
  return list.filter((c) => {
    if (c.state !== 'link_expired') return true
    if (c.totalCents === 0) return false
    const superseded = signed.some((s) => s.createdAt >= c.createdAt && !!c.opportunityId && s.opportunityId === c.opportunityId)
    return !superseded
  })
}
