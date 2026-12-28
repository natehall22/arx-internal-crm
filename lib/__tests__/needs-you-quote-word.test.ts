/** @jest-environment node */
// Today's "Needs you" says what a waiting quote is waiting FOR, in the company's word: approval where quotes are approved online.
import { buildNeedsYouList } from '@/lib/needs-you-strip'

const queue = { id: 'unsigned-proposals', title: 'Proposals waiting for a signature', count: 1, empty: '', items: [{ id: 'p1', title: 'Cedar Homes', detail: 'Sent', href: '/proposals/p1', ref: 'Proposal', note: 'waiting' }] }
const row = (quote?: { word: string; byApproval: boolean }) => buildNeedsYouList({ queues: [queue], health: null, strip: [], caps: { edit: false, billing: false, canJobBoard: false }, quote }).rows[0]

it.each([
  [{ word: 'Quote', byApproval: true }, 'Cedar Homes: quote awaiting approval', 'Open quote'],
  [{ word: 'Bid', byApproval: false }, 'Cedar Homes: bid waiting for a signature', 'Open bid'],
  [undefined, 'Cedar Homes: quote waiting for a signature', 'Open quote'],
])('%o', (quote, sentence, button) => {
  expect(row(quote)).toMatchObject({ sentence, action: { label: button } })
})
