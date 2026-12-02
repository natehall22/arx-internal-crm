/**
 * "Which signed contract belongs to this job" has ONE answer: the job's proposal → its opportunity → completed
 * contracts (lib/job-contract.ts), never an address match. Fixtures mirror live ARX cases (26-0015/26-0051 and
 * 26-0040/26-0049: two deals at one address, the old job-page lookup showed the other deal's contract).
 */
import { findJobSaleContracts, findJobSignedContracts, jobContractSeedTotal } from '@/lib/job-contract'
import { resolveJobOpportunityId, resolveJobProposalId } from '@/lib/job-sold-scope'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-a'
const OTHER = 'org-b'
const ADDR = '12 Oak St, Concord, NC'

function contract(id: string, patch: Record<string, unknown>) {
  return {
    id,
    org_id: ORG,
    status: 'completed',
    agreement_type: 'installation',
    project_address: ADDR,
    proposal_id: null,
    opportunity_id: null,
    project_cost: 1000,
    payment_method: 'cash',
    pdf_url: `org/${ORG}/contracts/${id}.pdf`,
    created_at: '2026-04-16T12:00:00Z',
    customer_signed_at: '2026-04-16T12:00:00Z',
    ...patch,
  }
}

function db() {
  return createFakeDb({
    opportunities: [
      { id: 'opp-first', org_id: ORG, address_text: ADDR },
      { id: 'opp-second', org_id: ORG, address_text: ADDR },
      { id: 'opp-legacy', org_id: ORG, address_text: '9 Elm St' },
      { id: 'opp-cancel', org_id: ORG, address_text: '5 Pine St' },
    ],
    projects: [
      { id: 'proj-first', org_id: ORG, opportunity_id: 'opp-first' },
      { id: 'proj-second', org_id: ORG, opportunity_id: 'opp-second' },
      { id: 'proj-legacy', org_id: ORG, opportunity_id: 'opp-legacy' },
      { id: 'proj-cancel', org_id: ORG, opportunity_id: 'opp-cancel' },
      { id: 'proj-orphan', org_id: ORG, opportunity_id: null },
    ],
    proposals: [
      { id: 'prop-second', org_id: ORG, opportunity_id: 'opp-second', project_id: 'proj-second', accepted_at: '2026-11-05T00:00:00Z' },
    ],
    order_form_contracts: [
      // Deal 1 at the address: a financed $25,894.28 roof, signed in April.
      contract('c-first', { opportunity_id: 'opp-first', project_cost: 25894.28, payment_method: 'finance' }),
      // Deal 2 at the SAME address: a $5,145.60 cash job signed in November (newer → the old address match picked it for deal 1).
      contract('c-second', { opportunity_id: 'opp-second', proposal_id: 'prop-second', project_cost: 5145.6, created_at: '2026-11-06T12:00:00Z' }),
      // A replaced agreement on deal 1: voided, never counts.
      contract('c-first-voided', { opportunity_id: 'opp-first', status: 'voided', project_cost: 99999, created_at: '2026-12-01T00:00:00Z' }),
      // A pending one on deal 1: never signed.
      contract('c-first-pending', { opportunity_id: 'opp-first', status: 'pending_customer', created_at: '2026-12-01T00:00:00Z' }),
      // A contingency on deal 1: signed, but carries no price → not a sale agreement.
      contract('c-first-contingency', { opportunity_id: 'opp-first', proposal_id: 'prop-contingency-only', agreement_type: 'contingency', project_cost: null, created_at: '2026-03-01T00:00:00Z' }),
      // Legacy job: contract only on the opportunity, typed address differs from the job's (26-0012).
      contract('c-legacy', { opportunity_id: 'opp-legacy', project_address: '9 Elm Street', project_cost: 11409.17 }),
      // Cancelled job: its agreement was voided by the cancel.
      contract('c-cancel', { opportunity_id: 'opp-cancel', status: 'voided' }),
      // Another company's contract on a look-alike opportunity id.
      contract('c-other-org', { org_id: OTHER, opportunity_id: 'opp-first', project_cost: 1 }),
    ],
  }).client
}

async function contractsFor(admin: never, job: { project_id: string | null; linked_proposal_id?: string | null; accepted_proposal_id?: string | null; address_text: string | null }) {
  const proposalId = await resolveJobProposalId(admin, ORG, job)
  const opportunityId = await resolveJobOpportunityId(admin, ORG, proposalId, job.project_id, job.address_text)
  return { opportunityId, sale: await findJobSaleContracts(admin, ORG, { proposalId, opportunityId }) }
}

describe('job → signed contract: one rule', () => {
  it('two deals at one address: each job gets its OWN contract, not the newest at the address', async () => {
    const admin = db()
    const first = await contractsFor(admin, { project_id: 'proj-first', address_text: ADDR })
    expect(first.opportunityId).toBe('opp-first')
    expect(first.sale.map((c) => c.id)).toEqual(['c-first'])
    expect(first.sale[0]).toMatchObject({ projectCost: 25894.28, paymentMethod: 'finance', status: 'completed' })

    const second = await contractsFor(admin, { project_id: 'proj-second', accepted_proposal_id: 'prop-second', address_text: ADDR })
    expect(second.opportunityId).toBe('opp-second')
    expect(second.sale.map((c) => c.id)).toEqual(['c-second'])
  })

  it('ignores voided and pending contracts and other companies; contingencies are signed but not sale agreements', async () => {
    const admin = db()
    const signed = await findJobSignedContracts(admin, ORG, { proposalId: null, opportunityId: 'opp-first' })
    expect(signed.map((c) => c.id)).toEqual(['c-first-contingency', 'c-first'])
    const sale = await findJobSaleContracts(admin, ORG, { proposalId: null, opportunityId: 'opp-first' })
    expect(sale.map((c) => c.id)).toEqual(['c-first'])
  })

  it('a proposal carrying only a contingency does not hide the sale agreement on the opportunity', async () => {
    const admin = db()
    const sale = await findJobSaleContracts(admin, ORG, { proposalId: 'prop-contingency-only', opportunityId: 'opp-first' })
    expect(sale.map((c) => c.id)).toEqual(['c-first'])
  })

  it('cancelled job: its voided agreement is not shown', async () => {
    const r = await contractsFor(db(), { project_id: 'proj-cancel', address_text: '5 Pine St' })
    expect(r.opportunityId).toBe('opp-cancel')
    expect(r.sale).toEqual([])
  })

  it('legacy job with no proposal: found through the project opportunity even when the typed address differs', async () => {
    const r = await contractsFor(db(), { project_id: 'proj-legacy', address_text: '9 Elm St' })
    expect(r.sale.map((c) => c.id)).toEqual(['c-legacy'])
  })

  it('no proposal and no project opportunity: the address leg finds a deal (last resort only)', async () => {
    const r = await contractsFor(db(), { project_id: 'proj-orphan', address_text: '9 Elm St' })
    expect(r.opportunityId).toBe('opp-legacy')
  })

  it('nothing to anchor on: no contracts, no address guessing at contracts', async () => {
    const r = await contractsFor(db(), { project_id: null, address_text: null })
    expect(r).toEqual({ opportunityId: null, sale: [] })
  })
})

describe('contract total a change order builds on', () => {
  const agreements = [{ projectCost: 9457.84 }]
  it('split deal that lost an agreement: the sale amount wins over the lower agreement sum (26-0040)', () => {
    expect(jobContractSeedTotal({ latestChangeOrderTotal: null, saleAmount: '14457.84', saleContracts: agreements })).toBe(14457.84)
    expect(jobContractSeedTotal({ latestChangeOrderTotal: null, saleAmount: 15501, saleContracts: [{ projectCost: 7939.12 }] })).toBe(15501)
  })
  it('latest change order wins over everything', () => {
    expect(jobContractSeedTotal({ latestChangeOrderTotal: 16000, saleAmount: 14457.84, saleContracts: agreements })).toBe(16000)
  })
  it('no sale amount yet: the signed agreements summed', () => {
    expect(jobContractSeedTotal({ latestChangeOrderTotal: null, saleAmount: null, saleContracts: [{ projectCost: 9457.84 }, { projectCost: 5000 }] })).toBe(14457.84)
    expect(jobContractSeedTotal({ latestChangeOrderTotal: null, saleAmount: 0, saleContracts: agreements })).toBe(9457.84)
  })
  it('nothing priced: 0', () => {
    expect(jobContractSeedTotal({ latestChangeOrderTotal: null, saleAmount: null, saleContracts: [{ projectCost: null }] })).toBe(0)
  })
})
