/**
 * The printed draw request: what the bank is asked for, what it was asked for before, what it holds, and the proof. PURE and client-safe:
 * lib/funding/draw-request-db.ts reads, components/funding/DrawRequest.tsx shows. Nothing is stored and nothing is marked as asked here.
 *
 * `missing` is for our office only (never printed) and never blocks: the bank decides what it needs.
 */
import { formatPrice } from '@/lib/format'
import type { CurrentContractTotal } from '@/lib/job-commission-base'
import { stillFailed, type PermitInspection } from '@/lib/job-permits'

import { heldFor, type FundingLine, type FundingPayer, type FundingView, type SignedChangeOrder } from './plan'

/** null = it could not be read. Said on the page, never shown as "none". */
type Read<T> = T[] | null
export type DrawInspection = { id: string; name: string; permit: string; on: string; result: 'passed' | 'failed' }
/** `signed` = a signing form everybody signed. A file only NAMED a lien waiver is `check`: a person looks whether it is signed. */
export type DrawWaiver = { id: string; title: string; on: string | null; by: string | null; state: 'signed' | 'waiting' | 'check' }
export type DrawPhoto = { id: string; href: string; caption: string | null; on: string }
export type DrawFacts = {
  client: string
  address: string
  jobNumber: string | null
  /** The city's inspections, one list per permit. */
  inspections: Read<{ permit: string; list: PermitInspection[] }>
  /** The job's permit number, when there is one. */
  permitNumber: string | null
  waivers: Read<DrawWaiver>
  photos: Read<DrawPhoto>
  /** Sent to the client, not signed yet: their numbers. */
  unsignedChangeOrders: Read<string>
  changeOrders: SignedChangeOrder[]
  /** The signed contract with its signed change orders, or why it cannot be worked out. */
  signed: { cents: number } | { unknown: Extract<CurrentContractTotal, { ok: false }>['reason'] }
  /** Money on each invoice from anybody but the client. */
  paidByOthers: ReadonlyMap<string, number>
}

export type DrawRow = { id: string; label: string; on: string | null; amountCents: number; heldCents: number; netCents: number; paidCents: number; release: boolean }
export type DrawRequest = {
  client: string
  address: string
  jobNumber: string | null
  permitNumber: string | null
  payer: Pick<FundingPayer, 'name' | 'contact_name' | 'contact_email' | 'contact_phone' | 'loan_number'>
  viaClient: boolean
  line: DrawRow
  /** The payer's percent, only when the held amount really is that percent of this draw. */
  heldBps: number | null
  /** The day it was asked for; null = not marked as asked yet (the page prints today). */
  askedOn: string | null
  /** Only when less was approved: what was asked for (the line itself is then the approved amount). */
  askedCents: number | null
  stage: { name: string; done: boolean } | null
  earlier: DrawRow[]
  /** Proof runs from the day of the draw before this one to the day the next one was asked for. */
  since: string | null
  until: string | null
  originalCents: number
  changeOrderCents: number
  contractCents: number
  /** This payer's share: all its lines, asked for so far with this one, held after this one, and not asked for yet. */
  shareCents: number
  askedToDateCents: number
  heldToDateCents: number
  leftCents: number
  changeOrders: SignedChangeOrder[]
  inspections: DrawInspection[]
  waivers: DrawWaiver[]
  photos: DrawPhoto[]
  missing: string[]
}

const sum = (rows: readonly DrawRow[], f: (r: DrawRow) => number) => rows.reduce((t, r) => t + f(r), 0)
const and = (words: string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`)
const usd = (cents: number) => formatPrice(cents / 100)

/** The job's own photo route: job photos are not in the bucket `filesObjectHref` serves. */
export const drawPhotoHref = (jobId: string, photoId: string): string => `/api/ops/jobs/${jobId}/photos/${photoId}/download`

/** "Lien" as its own word (an underscore ends a word too), so "Client waiver" is not one. */
export const isLienWaiver = (name: string | null | undefined): boolean => !!name && /(^|[^a-z])liens?([^a-z]|$)/i.test(name) && /waiver/i.test(name)

/** Only a line a bank or an investor is asked for has a request. */
export const hasDrawRequest = (l: Pick<FundingLine, 'payerKind'>): boolean => l.payerKind === 'bank' || l.payerKind === 'investor'

export function buildDrawRequest(view: FundingView, lineId: string, facts: DrawFacts): DrawRequest | null {
  const at = view.lines.findIndex((l) => l.id === lineId)
  const l = view.lines[at]
  const payer = view.payers.find((p) => p.id === l?.payerId)
  if (!l || !payer || !hasDrawRequest(l)) return null
  const row = (x: FundingLine): DrawRow => ({
    id: x.id, label: x.label, on: x.askedOn, amountCents: x.amountCents, heldCents: x.kind === 'release' ? 0 : x.heldCents, netCents: x.netCents,
    // The bank's page shows the bank's money. Paid through the client = the client's payment is the bank's.
    paidCents: !x.invoice ? 0 : x.viaClient ? x.invoice.paidCents : Math.min(x.invoice.paidCents, facts.paidByOthers.get(x.invoice.id) ?? 0),
    release: x.kind === 'release',
  })
  // Asked for before this one. An invoice put on the plan later has no asked day: its place on the plan says. Printed again next year, it is the same page.
  const others = view.lines.map((x, i) => ({ x, i })).filter(({ x }) => x.payerId === l.payerId && x.id !== l.id && (x.askedOn || x.invoice))
  const isBefore = ({ x, i }: { x: FundingLine; i: number }) => (
    x.askedOn && l.askedOn ? x.askedOn < l.askedOn || (x.askedOn === l.askedOn && i < at) : l.askedOn ? i < at : true
  )
  const before = others.filter(isBefore).map((o) => o.x)
  const earlier = before.map(row)
  const line = row(l)
  const all = [...earlier, line]
  const draws = all.filter((r) => !r.release)
  const asked = sum(draws, (r) => r.amountCents)
  const since = before.reduce<string | null>((d, x) => (x.askedOn && (!d || x.askedOn > d) ? x.askedOn : d), null)
  const until = !l.askedOn ? null : others.filter((o) => !isBefore(o)).reduce<string | null>((d, { x }) => (x.askedOn && (!d || x.askedOn < d) ? x.askedOn : d), null)
  // The day the next draw was asked for belongs to that draw, unless both were asked for on one day.
  const ended = (on: string) => !!until && (until === l.askedOn ? on > until : on >= until)
  const inWindow = <T extends { on: string | null }>(list: T[] | null) => (list ?? []).filter((x) => !x.on || ((!since || x.on >= since) && !ended(x.on)))
  const waivers = inWindow(facts.waivers)
  const photos = inWindow(facts.photos)
  const permits = (facts.inspections ?? []).map((p) => ({ ...p, list: p.list.filter((i) => !ended(i.date)) }))
  const inspections = permits.flatMap((p) => p.list.flatMap((i): Array<DrawInspection & { at: string }> => (i.result === 'scheduled' ? [] : [{ id: i.id, name: i.type, permit: p.permit, on: i.date, result: i.result, at: i.createdAt }])))
    .sort((a, b) => a.on.localeCompare(b.on) || a.at.localeCompare(b.at)).map(({ at: _at, ...i }) => i)
  const changeOrderCents = facts.changeOrders.reduce((t, c) => t + c.deltaCents, 0)

  const missing: string[] = []
  if (l.stageName && !l.stageDone) missing.push(`${l.stageName} is not marked done.`)
  if (payer.kind === 'bank' && !payer.loan_number) missing.push('No loan number. Add it under who pays.')
  for (const x of [...before, l]) if (x.invoice && x.invoiceDiffCents !== 0) missing.push(`The invoice for ${x.label} bills ${usd(x.invoice.billedCents)}, but the plan and this page say ${usd(x.netCents)}. Open that line and match them.`)
  for (const x of [...before, l]) if (x.state === 'paid' && row(x).paidCents === 0) missing.push(`${x.label} is paid, but no ${payer.kind} payment is on its invoice.`)
  // No signed contract in here (priced by hand): nothing to compare, so nothing is said. Every other reason means the original contract may be wrong.
  if ('unknown' in facts.signed) {
    if (facts.signed.unknown === 'change_order_chain_conflict') missing.push('The first signed change order starts from a different price than the signed contract, so the original contract on this page may be wrong. Check them first.')
    else if (facts.signed.unknown !== 'no_signed_contract') missing.push('The signed contract could not be read, so the original contract on this page is not checked. Refresh before you print.')
  } else if (facts.signed.cents !== view.contractCents) missing.push(`The job's price is ${usd(view.contractCents)}, but the signed contract and change orders add up to ${usd(facts.signed.cents)}. Fix the price first: the original contract on this page is worked out from it.`)
  if (facts.photos === null) missing.push('Photos could not be read. Refresh before you print.')
  else if (photos.length === 0) missing.push(since ? 'No photos since the last draw.' : 'No photos on this job.')
  if (facts.inspections === null) missing.push('Inspections could not be read. Refresh before you print.')
  else if (inspections.length === 0) missing.push('No inspection result on file.')
  else {
    for (const p of permits) for (const i of stillFailed(p.list)) missing.push(`${i.type} failed and has not passed yet.`)
    if (!inspections.some((i) => i.result === 'passed')) missing.push('No inspection has passed yet.')
  }
  if (facts.waivers === null) missing.push('Lien waivers could not be read. Refresh before you print.')
  else if (!waivers.some((w) => w.state === 'signed')) missing.push(since ? 'No signed lien waiver since the last draw.' : 'No signed lien waiver.')
  for (const w of waivers) {
    if (w.state === 'waiting') missing.push(`${w.title} is not signed yet.`)
    if (w.state === 'check') missing.push(`${w.title}: check that it is signed. It prints only if you say so below.`)
  }
  if (facts.unsignedChangeOrders === null) missing.push('Change orders could not be read. Refresh before you print.')
  else if (facts.unsignedChangeOrders.length > 0) missing.push(`Change order ${and(facts.unsignedChangeOrders)} ${facts.unsignedChangeOrders.length > 1 ? 'are' : 'is'} not signed, so ${facts.unsignedChangeOrders.length > 1 ? 'they are' : 'it is'} not on this page.`)
  if (view.notPlacedCents !== 0) missing.push('The plan does not add up to the contract yet.')

  return {
    client: facts.client, address: facts.address, jobNumber: facts.jobNumber, permitNumber: facts.permitNumber, changeOrders: facts.changeOrders,
    waivers: waivers.filter((w) => w.state !== 'waiting'), photos, inspections,
    payer, viaClient: l.viaClient, line, askedOn: l.askedOn, askedCents: l.partApproved ? l.askedCents : null,
    heldBps: line.heldCents > 0 && heldFor(l.kind, l.amountCents, payer.held_bps) === line.heldCents ? payer.held_bps : null,
    stage: l.stageName ? { name: l.stageName, done: l.stageDone } : null,
    earlier, since, until,
    originalCents: view.contractCents - changeOrderCents, changeOrderCents, contractCents: view.contractCents,
    shareCents: payer.placedCents,
    askedToDateCents: asked,
    heldToDateCents: Math.max(0, sum(draws, (r) => r.heldCents) - sum(all.filter((r) => r.release), (r) => r.amountCents)),
    leftCents: Math.max(0, payer.placedCents - asked),
    missing,
  }
}
