/**
 * The funding plan of a job (home builders): who pays, in what pieces, and where each piece stands. PURE and client-safe.
 * Rows come from lib/funding/plan-db.ts; every write is a SQL function of migration 202612290100 (one lock per job).
 *
 * What is stored: payers, lines, when a line was asked for and approved, and how much of it is held back.
 * What is NEVER stored: billed and paid. They are read from the line's one live invoice, so a voided, edited or undone invoice
 * shows at once. All money is whole cents; billed + held is always exactly the line's amount.
 */
import type { PaymentPayer } from '@/lib/types/job-payments'

export type PayerKind = 'buyer' | 'bank' | 'investor' | 'own_money'
export type LineKind = 'deposit' | 'draw' | 'change_order' | 'final' | 'release' | 'other'

export const PAYER_KIND_LABELS: Record<PayerKind, string> = { buyer: 'Buyer', bank: 'Bank', investor: 'Investor', own_money: 'Our own money' }
/** What a person may add. Held money given back has its own action (it can never be more than is held). */
export const LINE_KIND_LABELS: Record<Exclude<LineKind, 'release'>, string> = { deposit: 'Deposit', draw: 'Draw', change_order: 'Change order', final: 'Final payment', other: 'Other' }

export type FundingPayer = {
  id: string
  kind: PayerKind
  name: string
  contact_name: string | null
  contact_email: string | null
  contact_phone: string | null
  loan_number: string | null
  held_bps: number
  pays: 'us' | 'client'
  version: number
}

export type FundingLineRow = {
  id: string
  payer_id: string
  kind: LineKind
  label: string
  amount_cents: number
  held_cents: number | null
  /** Before held money, as they were said. amount_cents is the plan. */
  asked_cents: number | null
  approved_cents: number | null
  stage_key: string | null
  change_order_id: string | null
  held_from_payer_id: string | null
  adopted: boolean
  asked_on: string | null
  approved_on: string | null
  short_payer_id: string | null
  sort_order: number
  version: number
  created_at: string
}

/** A live (not void) invoice of the job. `owedCents` = THE balance rule (lib/invoice-balance.ts). */
export type FundingInvoice = {
  id: string
  number: string
  status: string
  totalCents: number
  taxCents: number
  owedCents: number
  dueAt: string | null
  /** Went out by email (an invoice paid from money on the job may be issued without one). */
  emailed: boolean
  lineId: string | null
  /** The invoice's own first line, to tell invoices apart. */
  description: string | null
  /** A builder's lot extra work: billed on top of the contract, never part of a plan. */
  extraWork: boolean
  /** See FundingLine.checkWhoPaid. */
  nobodyElsePaid?: boolean
}

export type SignedChangeOrder = { id: string; number: string; description: string | null; deltaCents: number; payerId: string | null }
export type FundingStage = { key: string; name: string; done: boolean }

export type LineState = 'own' | 'not_ready' | 'asked' | 'approved' | 'invoice_draft' | 'billed' | 'part_paid' | 'paid'

export type FundingLine = {
  id: string
  version: number
  label: string
  kind: LineKind
  payerId: string
  payerName: string
  payerKind: PayerKind
  /** The bank pays the client, who then pays us. */
  viaClient: boolean
  /** Whose money pays this line, as the payments list says it (whoever was marked for the rest, once paid short). */
  paidBy: PaymentPayer
  /** The client is marked for the rest, but only their own payments are on it: probably the bank's was saved as theirs. */
  checkWhoPaid: boolean
  /** The payer behind `paidBy`: who the invoice is sent to now. */
  owesPayerId: string
  amountCents: number
  heldCents: number
  /** Asked for and approved, before held money; null = not yet. */
  askedCents: number | null
  approvedCents: number | null
  /** The bank approved less than was asked; the rest is its own line. */
  partApproved: boolean
  /** What is asked for / billed: the amount less what is held. */
  netCents: number
  state: LineState
  askedOn: string | null
  approvedOn: string | null
  stageKey: string | null
  stageName: string | null
  stageDone: boolean
  changeOrderId: string | null
  adopted: boolean
  invoice: { id: string; number: string; status: string; billedCents: number; paidCents: number; owedCents: number; dueAt: string | null; emailed: boolean } | null
  /** Paid short: who owes the rest. */
  shortPayerId: string | null
  /** The invoice no longer bills what the plan says (it was edited): invoice minus plan. */
  invoiceDiffCents: number
  can: { edit: boolean; remove: boolean; ask: boolean; pullBack: boolean; approve: boolean; bill: boolean; markShort: boolean; matchInvoice: boolean }
}

export type PayerTotals = { placedCents: number; billedCents: number; paidCents: number; heldCents: number; releasableCents: number; /** Held money already billed back to them. */ givenBackCents: number }

export type FundingView = {
  contractCents: number
  inCents: number
  /** Asked for and not billed yet, before held money (the same amount every screen calls "Asked for"). */
  askedCents: number
  billedUnpaidCents: number
  heldCents: number
  /** Contract less every line. Above 0 = nobody is down for it yet; below 0 = the lines add up to more than the contract. */
  notPlacedCents: number
  payers: Array<FundingPayer & PayerTotals>
  lines: FundingLine[]
  /** Signed change orders with no line, while the plan is short. */
  changeOrdersToPlace: Array<SignedChangeOrder & { placeCents: number }>
  /** The lines add up to more than the contract: how much can still come off a line that is not billed; the rest is owed back. */
  over: {
    cents: number
    /** On lines nobody was asked for or billed yet. */
    lowerCents: number
    /** On lines asked for or approved, not billed: pull these back, then lower them. */
    pullBack: Array<{ id: string; label: string }>
    pullBackCents: number
    /** On money still held: that much less is ever released. */
    held: Array<{ payerId: string; name: string; cents: number }>
    /** On held money already on its own line, not billed: lower that line first, then what the payer holds. `asked` = pull it back first. */
    heldLines: Array<{ id: string; label: string; cents: number; asked: boolean }>
    /** Billed for more than the contract. Never counts held or only-asked money. */
    owedBackCents: number
  } | null
  /** Invoices on the job that no line holds. */
  otherInvoices: Array<{ id: string; number: string; cents: number; description: string | null; status: string }>
  /** More held money was given back than is held now (an invoice it came from was voided). */
  overReleasedCents: number
}

/** Percent held on an amount: half a cent rounds up. Mirrors SQL funding_held_for (parity test in the money suite). */
export function heldFor(kind: LineKind, amountCents: number, heldBps: number): number {
  return kind === 'draw' || kind === 'change_order' || kind === 'other' ? Math.floor((amountCents * heldBps + 5000) / 10000) : 0
}

/** Split an amount into `n` whole-cent pieces that add up to it exactly; the last piece takes the odd cents. */
export function splitEvenly(totalCents: number, n: number): number[] {
  const count = Math.max(1, Math.floor(n))
  const each = Math.floor(totalCents / count)
  return Array.from({ length: count }, (_, i) => (i === count - 1 ? totalCents - each * (count - 1) : each))
}

/** Who the payments list means by each payer of a plan. The bank paying the client = the client pays us. */
export function paymentPayerOf(p: { kind: string; pays: string }): PaymentPayer {
  if (p.pays === 'client' || p.kind === 'buyer') return 'homeowner'
  return p.kind === 'bank' ? 'financing' : 'other'
}

/**
 * Which payer owes a line now. THE one rule (screen, server, portal): whoever was marked for the rest, only while money is on the invoice
 * (part paid, or paid). Sent, draft, void or no invoice = the line's own payer, whatever mark an undone payment or a copy left behind.
 */
export function owingPayerId(line: { payer_id: string; short_payer_id: string | null }, invoiceStatus: string | null | undefined): string {
  return line.short_payer_id && (invoiceStatus === 'partially_paid' || invoiceStatus === 'paid') ? line.short_payer_id : line.payer_id
}

export const needsApproval = (kind: PayerKind) => kind === 'bank' || kind === 'investor'

export function buildFundingView(input: {
  contractCents: number
  inCents: number
  payers: readonly FundingPayer[]
  lines: readonly FundingLineRow[]
  invoices: readonly FundingInvoice[]
  changeOrders: readonly SignedChangeOrder[]
  stages: readonly FundingStage[]
}): FundingView {
  const payer = new Map(input.payers.map((p) => [p.id, p]))
  const byLine = new Map(input.invoices.filter((i) => i.lineId).map((i) => [i.lineId as string, i]))
  const stage = new Map(input.stages.map((s) => [s.key, s]))

  const lines = [...input.lines]
    .sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
    .map((l): FundingLine => {
      const p = payer.get(l.payer_id)
      const kind = p?.kind ?? 'buyer'
      const inv = byLine.get(l.id) ?? null
      // Asked for or billed: the held amount is fixed on the line. Before that it follows the payer's percent.
      const held = l.held_cents ?? heldFor(l.kind, l.amount_cents, p?.held_bps ?? 0)
      const net = l.amount_cents - held
      const billed = inv ? inv.totalCents - inv.taxCents : 0
      const paid = inv && inv.status !== 'draft' ? Math.max(0, inv.totalCents - inv.owedCents) : 0
      const state: LineState = inv
        ? inv.status === 'draft' ? 'invoice_draft' : inv.status === 'paid' || inv.owedCents <= 0 ? 'paid' : paid > 0 ? 'part_paid' : 'billed'
        : kind === 'own_money' ? 'own' : l.approved_on ? 'approved' : l.asked_on ? 'asked' : 'not_ready'
      const diff = inv ? billed - net : 0
      const s = l.stage_key ? stage.get(l.stage_key) : undefined
      const open = state === 'not_ready' || state === 'own'
      const checkWhoPaid = !!inv?.nobodyElsePaid && !!l.short_payer_id
      const owes = checkWhoPaid ? l.payer_id : owingPayerId(l, inv?.status)
      return {
        id: l.id, version: l.version, label: l.label, kind: l.kind,
        payerId: l.payer_id, payerName: p?.name ?? 'Unknown', payerKind: kind, viaClient: p?.pays === 'client' && needsApproval(kind),
        paidBy: paymentPayerOf(payer.get(owes) ?? { kind: 'buyer', pays: 'us' }),
        owesPayerId: owes, checkWhoPaid,
        amountCents: l.amount_cents, heldCents: held, netCents: net, state,
        askedCents: l.asked_cents, approvedCents: l.approved_cents, partApproved: l.approved_cents !== null && l.asked_cents !== null && l.approved_cents < l.asked_cents,
        askedOn: l.asked_on, approvedOn: l.approved_on,
        stageKey: l.stage_key, stageName: s?.name ?? null, stageDone: !!s?.done,
        changeOrderId: l.change_order_id, adopted: l.adopted,
        invoice: inv ? { id: inv.id, number: inv.number, status: inv.status, billedCents: billed, paidCents: paid, owedCents: inv.owedCents, dueAt: inv.dueAt, emailed: inv.emailed } : null,
        shortPayerId: state === 'part_paid' && inv?.status === 'partially_paid' ? l.short_payer_id : null,
        invoiceDiffCents: diff,
        can: {
          edit: open,
          remove: open || (!!inv && l.adopted),
          ask: state === 'not_ready' && needsApproval(kind),
          pullBack: state === 'asked' || state === 'approved',
          approve: state === 'asked',
          bill: state === 'approved' || (state === 'not_ready' && kind === 'buyer'),
          markShort: state === 'part_paid',
          matchInvoice: diff !== 0,
        },
      }
    })

  const sum = (list: readonly FundingLine[], f: (l: FundingLine) => number) => list.reduce((t, l) => t + f(l), 0)
  // Held money given back was already counted inside the draws it came from, so it never adds to what is placed.
  const own = lines.filter((l) => l.kind !== 'release')
  const releases = input.lines.filter((l) => l.kind === 'release')
  const placed = sum(own, (l) => l.amountCents)
  const notPlaced = input.contractCents - placed

  const payers = input.payers.map((p) => {
    const mine = own.filter((l) => l.payerId === p.id)
    const heldByP = sum(mine.filter((l) => l.invoice), (l) => l.heldCents)
    const back = releases.filter((r) => r.held_from_payer_id === p.id)
    const billedBack = back.filter((r) => byLine.has(r.id)).reduce((t, r) => t + r.amount_cents, 0)
    const all = lines.filter((l) => l.payerId === p.id)
    return {
      ...p,
      placedCents: sum(mine, (l) => l.amountCents),
      billedCents: sum(all, (l) => l.invoice?.billedCents ?? 0),
      paidCents: sum(all, (l) => l.invoice?.paidCents ?? 0),
      // Drops as each piece given back is billed.
      heldCents: Math.max(0, heldByP - billedBack),
      givenBackCents: billedBack,
      releasableCents: Math.max(0, heldByP - back.reduce((t, r) => t + r.amount_cents, 0)),
      overReleased: Math.max(0, billedBack - heldByP),
    }
  })

  let room = Math.max(0, notPlaced)
  const withLine = new Set(input.lines.map((l) => l.change_order_id).filter(Boolean))
  const changeOrdersToPlace: FundingView['changeOrdersToPlace'] = []
  for (const co of input.changeOrders) {
    if (room <= 0 || co.deltaCents <= 0 || withLine.has(co.id)) continue
    const placeCents = Math.min(room, co.deltaCents)
    changeOrdersToPlace.push({ ...co, placeCents })
    room -= placeCents
  }

  // What to lower, in the order that costs the least: not asked yet, then asked, then held. What is left over is already billed.
  const overCents = Math.max(0, -notPlaced)
  let still = overCents
  const take = (cents: number) => { const t = Math.min(still, Math.max(0, cents)); still -= t; return t }
  const lowerCents = take(sum(own.filter((l) => l.can.edit), (l) => l.amountCents))
  const asked = own.filter((l) => l.state === 'asked' || l.state === 'approved').reverse()
  const pullBack: Array<{ id: string; label: string }> = []
  let pullBackCents = 0
  for (const l of asked) {
    const t = take(l.amountCents)
    if (t > 0) { pullBack.push({ id: l.id, label: l.label }); pullBackCents += t }
  }
  const held = payers.map((p) => ({ payerId: p.id, name: p.name, cents: take(p.releasableCents) })).filter((h) => h.cents > 0)
  const heldLines = lines.filter((l) => l.kind === 'release' && !l.invoice).map((l) => ({ id: l.id, label: l.label, cents: take(l.amountCents), asked: !l.can.edit })).filter((h) => h.cents > 0)
  const billedCents = input.invoices.filter((i) => !i.extraWork).reduce((t, i) => t + i.totalCents - i.taxCents, 0)
  return {
    contractCents: input.contractCents,
    inCents: input.inCents,
    askedCents: sum(lines.filter((l) => l.state === 'asked' || l.state === 'approved'), (l) => l.amountCents),
    billedUnpaidCents: sum(lines.filter((l) => l.invoice && l.state !== 'paid'), (l) => (l.invoice?.status === 'draft' ? l.invoice.billedCents : l.invoice?.owedCents ?? 0)),
    heldCents: payers.reduce((t, p) => t + p.heldCents, 0),
    notPlacedCents: notPlaced,
    payers: payers.map(({ overReleased: _over, ...p }) => p),
    lines,
    changeOrdersToPlace,
    over: overCents > 0 ? { cents: overCents, lowerCents, pullBack, pullBackCents, held, heldLines, owedBackCents: Math.max(0, billedCents - input.contractCents) } : null,
    otherInvoices: input.invoices.filter((i) => !i.lineId && !i.extraWork).map((i) => ({ id: i.id, number: i.number, cents: i.totalCents - i.taxCents, description: i.description, status: i.status })),
    overReleasedCents: payers.reduce((t, p) => t + p.overReleased, 0),
  }
}
