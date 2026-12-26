/** Which of a deal's quotes count when an uploaded contract is turned into a sale. Pure: the upload route and the Customer File share it. */
type QuoteState = { status: string | null; accepted_at?: string | null }

export const isAccepted = (q: QuoteState) => q.status === 'accepted' || !!q.accepted_at
export const isDraft = (q: QuoteState) => q.status === 'draft' && !isAccepted(q)

/** A declined quote is out. A draft counts only when no quote was ever sent. */
export function liveQuotes<T extends QuoteState>(rows: T[]): T[] {
  const open = rows.filter((q) => q.status !== 'declined')
  const sent = open.filter((q) => !isDraft(q))
  return sent.length ? sent : open
}

/** Does the deal have a quote the customer was given? Without one, only the office can finish a waiting contract. */
export const hasGivenQuote = (rows: QuoteState[]) => liveQuotes(rows).some((q) => !isDraft(q))
