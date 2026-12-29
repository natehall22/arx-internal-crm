/**
 * The printed draw request: what the bank is asked for, what it was asked for before, what it holds, and the proof. PURE and client-safe:
 * lib/funding/draw-request-db.ts reads, components/funding/DrawRequest.tsx shows. Nothing is stored and nothing is marked as asked here.
 *
 * `missing` is for our office only (never printed) and never blocks: the bank decides what it needs.
 */
import type { FundingLine, FundingPayer, FundingView, SignedChangeOrder } from './plan'

/** null = it could not be read. Said on the page, never shown as "none". */
type Read<T> = T[] | null
export type DrawInspection = { id: string; name: string; permit: string | null; on: string; result: 'scheduled' | 'passed' | 'failed' }
export type DrawWaiver = { id: string; title: string; on: string | null; signed: boolean }
export type DrawPhoto = { id: string; href: string; caption: string | null; on: string }
export type DrawFacts = {
  client: string
  address: string
  jobNumber: string | null
  inspections: Read<DrawInspection>
  /** Job permit fields kept before the permit list: the number, when there is one. */
  permitNumber: string | null
  waivers: Read<DrawWaiver>
  photos: Read<DrawPhoto>
  /** Sent to the client, not signed yet: their numbers. */
  unsignedChangeOrders: Read<string>
  changeOrders: SignedChangeOrder[]
}

export type DrawRow = { id: string; label: string; on: string | null; amountCents: number; heldCents: number; netCents: number; paidCents: number; release: boolean }
export type DrawRequest = Omit<DrawFacts, 'photos' | 'waivers' | 'inspections'> & {
  payer: Pick<FundingPayer, 'name' | 'contact_name' | 'contact_email' | 'contact_phone' | 'loan_number' | 'held_bps'>
  viaClient: boolean
  line: DrawRow
  /** The day it was asked for; null = not marked as asked yet (the page prints today). */
  askedOn: string | null
  /** Only when less was approved: what was asked for (the line itself is then the approved amount). */
  askedCents: number | null
  stage: { name: string; done: boolean } | null
  earlier: DrawRow[]
  /** The day of the draw before this one: photos and waivers are the ones since then. */
  since: string | null
  originalCents: number
  changeOrderCents: number
  contractCents: number
  /** This payer's share: all its lines, asked for so far with this one, held after this one, and not asked for yet. */
  shareCents: number
  askedToDateCents: number
  heldToDateCents: number
  leftCents: number
  inspections: DrawInspection[]
  waivers: DrawWaiver[]
  photos: DrawPhoto[]
  missing: string[]
}

const row = (l: FundingLine): DrawRow => ({
  id: l.id, label: l.label, on: l.askedOn, amountCents: l.amountCents, heldCents: l.kind === 'release' ? 0 : l.heldCents,
  netCents: l.netCents, paidCents: l.invoice?.paidCents ?? 0, release: l.kind === 'release',
})
const sum = (rows: readonly DrawRow[], f: (r: DrawRow) => number) => rows.reduce((t, r) => t + f(r), 0)
const and = (words: string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`)

/** Only a line a bank or an investor is asked for has a request. */
export const hasDrawRequest = (l: Pick<FundingLine, 'payerKind'>): boolean => l.payerKind === 'bank' || l.payerKind === 'investor'

export function buildDrawRequest(view: FundingView, lineId: string, facts: DrawFacts): DrawRequest | null {
  const at = view.lines.findIndex((l) => l.id === lineId)
  const l = view.lines[at]
  const payer = view.payers.find((p) => p.id === l?.payerId)
  if (!l || !payer || !hasDrawRequest(l)) return null
  // Asked for before this one. An invoice put on the plan later has no asked day: its place on the plan says. Printed again next year, it is the same page.
  const before = view.lines.filter((x, i) => x.payerId === l.payerId && x.id !== l.id && (x.askedOn || x.invoice) && (
    x.askedOn && l.askedOn ? x.askedOn < l.askedOn || (x.askedOn === l.askedOn && i < at) : l.askedOn ? i < at : true
  ))
  const earlier = before.map(row)
  const line = row(l)
  const all = [...earlier, line]
  const draws = all.filter((r) => !r.release)
  const asked = sum(draws, (r) => r.amountCents)
  const since = before.reduce<string | null>((d, x) => (x.askedOn && (!d || x.askedOn > d) ? x.askedOn : d), null)
  const changeOrderCents = facts.changeOrders.reduce((t, c) => t + c.deltaCents, 0)
  const fresh = <T extends { on: string | null }>(list: T[] | null) => (list ?? []).filter((x) => !since || !x.on || x.on >= since)
  const waivers = fresh(facts.waivers)
  const photos = fresh(facts.photos)
  const inspections = facts.inspections ?? []

  const missing: string[] = []
  if (l.stageName && !l.stageDone) missing.push(`${l.stageName} is not marked done.`)
  if (payer.kind === 'bank' && !payer.loan_number) missing.push('No loan number. Add it under who pays.')
  if (facts.photos === null) missing.push('Photos could not be read. Refresh before you print.')
  else if (photos.length === 0) missing.push(since ? 'No photos since the last draw.' : 'No photos on this job.')
  // The newest answer per inspection counts: failed, then passed = passed.
  const newest = new Map<string, DrawInspection>()
  for (const i of [...inspections].sort((a, b) => a.on.localeCompare(b.on))) newest.set(`${i.permit ?? ''}|${i.name.trim().toLowerCase()}`, i)
  const open = Array.from(newest.values())
  if (facts.inspections === null) missing.push('Inspections could not be read. Refresh before you print.')
  else if (inspections.length === 0) missing.push('No inspection result on file.')
  else {
    for (const i of open) if (i.result === 'failed') missing.push(`${i.name} failed and has not passed yet.`)
    if (!inspections.some((i) => i.result === 'passed')) missing.push('No inspection has passed yet.')
  }
  if (facts.waivers === null) missing.push('Lien waivers could not be read. Refresh before you print.')
  else if (!waivers.some((w) => w.signed)) missing.push(since ? 'No signed lien waiver since the last draw.' : 'No signed lien waiver.')
  for (const w of waivers) if (!w.signed) missing.push(`${w.title} is not signed yet.`)
  if (facts.unsignedChangeOrders === null) missing.push('Change orders could not be read. Refresh before you print.')
  else if (facts.unsignedChangeOrders.length > 0) missing.push(`Change order ${and(facts.unsignedChangeOrders)} ${facts.unsignedChangeOrders.length > 1 ? 'are' : 'is'} not signed, so ${facts.unsignedChangeOrders.length > 1 ? 'they are' : 'it is'} not on this page.`)
  if (view.notPlacedCents !== 0) missing.push('The plan does not add up to the contract yet.')

  return {
    ...facts, waivers: waivers.filter((w) => w.signed), photos, inspections: inspections.filter((i) => i.result !== 'scheduled'),
    payer, viaClient: l.viaClient, line, askedOn: l.askedOn, askedCents: l.partApproved ? l.askedCents : null,
    stage: l.stageName ? { name: l.stageName, done: l.stageDone } : null,
    earlier, since,
    originalCents: view.contractCents - changeOrderCents, changeOrderCents, contractCents: view.contractCents,
    shareCents: payer.placedCents,
    askedToDateCents: asked,
    heldToDateCents: Math.max(0, sum(draws, (r) => r.heldCents) - sum(all.filter((r) => r.release), (r) => r.amountCents)),
    leftCents: Math.max(0, payer.placedCents - asked),
    missing,
  }
}
