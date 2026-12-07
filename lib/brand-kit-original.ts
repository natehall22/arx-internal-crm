/**
 * The original company's bundled brand kit: the wording and artwork its documents carried before every company's kit lived on
 * its own org row (`orgs.brand_kit`, lib/org-brand-kit.ts). Pure and client-safe.
 *
 * Used for three things only, and never to decide what a company may print:
 *   1. the SOURCE of the original company's seed (supabase/data-fixes/2026-12-07_brand_kit_original_company.sql); a parity test
 *      (lib/__tests__/brand-kit.test.ts) keeps the seed's JSON equal to `originalBrandKitSeed()`;
 *   2. the deploy-order fallback in `resolveBrandKit` while that seed is not applied (org flagged original_brand, no kit stored:
 *      logged loudly) — delete with this file once the seed is applied and verified;
 *   3. proposal snapshots saved before the kit existed (ProposalPDFv2 prints them as they always printed).
 */
import { CONTINGENCY_TERMS, INSTALLATION_TERMS, REPAIR_TERMS, type TermsSection } from '@/lib/contracts/terms'

export type WaysToPayOption = { id: string; headline: string; body: string }

/** Proposal PDF copy that is the company's own promise: warranties, the Ways to Pay page and the insurance line. */
export type ProposalCopy = {
  /** "Our Warranties" list (page 5). Empty = no warranties block. */
  warranties: string[]
  /** The Ways to Pay page (page 6). null = no page (the PDF is one page shorter). */
  waysToPay: { title: string; subtitle: string; options: WaysToPayOption[]; closing: string; closingSubtext: string; disclaimer: string } | null
  /** Line under Why-us; `{company}` becomes the short name. '' = none. */
  insuranceNote: string
}

/** The appointment card's words, and the sample marketer the card opens with. */
export type PrintCardCopy = { cardTagline?: string; cardRole?: string; sampleMarketer?: { name: string; phone: string } }

export type ContractTermsSet = { installation: readonly TermsSection[]; contingency: readonly string[]; repair: readonly string[] }

/** Bundled artwork files (under /public/brand) — referenced only by the deploy-order fallback; the seed uploads the same bytes. */
export const ORIGINAL_DOCUMENT_LOGO_FILE = '/brand/arx-shield.png'
export const ORIGINAL_REPORT_LOGO_FILE = '/brand/arx-report-logo.png'
/** md5 of those files (= the storage eTag of a single-part upload): the seed refuses unless the uploaded objects match. */
export const ORIGINAL_LOGO_MD5 = { document: 'ae2ee44ceb87db7e552f95cdd8def642', report: 'c85f4cb8ac42d6146f8fc1670af001b5' } as const

export const ORIGINAL_PROPOSAL_COPY: Readonly<ProposalCopy> = Object.freeze({
  warranties: [
    '5-Year Workmanship Warranty',
    '1-Year No-Leak Guarantee',
    '25-Year Manufacturer Warranty',
    '6-Month Post-Installation Checkup',
    // roofing-ok: the original company's own kit wording (seed source / deploy-order fallback); printed only from its kit
    '12-Month Roof Inspection',
  ],
  waysToPay: {
    title: 'Ways to Pay',
    subtitle: 'One project, flexible ways to pay — choose what works for you',
    // Listed as equal options, not steps: no ranking, no "most homeowners" framing.
    options: [
      { id: 'full', headline: 'Pay in full', body: 'Pay by cash or check. Simple, fast, and nothing to apply for.' },
      {
        id: 'financing',
        headline: 'Monthly payment plans',
        // roofing-ok: the original company's own kit wording (seed source / deploy-order fallback); printed only from its kit
        body: 'Get your roof now and pay monthly over time if you qualify — including a 12-month no-payment option. No prepayment penalty, so pay it off early anytime.',
      },
      {
        id: 'insurance',
        // roofing-ok: the original company's own kit wording (seed source / deploy-order fallback); printed only from its kit
        headline: 'Insurance claim',
        // roofing-ok: the original company's own kit wording (seed source / deploy-order fallback); printed only from its kit
        body: "Storm damage? Your homeowner's insurance may help pay for your new roof. We document everything with photos and a written scope and walk you through the claim from start to finish.",
      },
      {
        id: 'combined',
        headline: 'Mix and match',
        // roofing-ok: the original company's own kit wording (seed source / deploy-order fallback); printed only from its kit
        body: "Use any combination. If insurance doesn't cover the whole project — your deductible or upgrades — pay the rest in full or with a payment plan.",
      },
    ],
    closing: 'Same Quality, However You Pay',
    closingSubtext: 'Every option gets the same materials, the same crew standards, and the same final walkthrough.',
    disclaimer:
      'Financing through third-party lenders, subject to credit approval; exact terms come from the lender at application. Not a credit offer. How you pay does not change the Total Investment on the next page.',
  },
  // roofing-ok: the original company's own kit wording (seed source / deploy-order fallback); printed only from its kit
  insuranceNote: 'Insurance coverage decisions are made by the carrier. {company} can assist throughout the process.',
})

export const ORIGINAL_PRINT_CARD: Readonly<PrintCardCopy> = Object.freeze({
  cardTagline: 'Free Inspection',
  // roofing-ok: the original company's own kit wording (seed source / deploy-order fallback); printed only from its kit
  cardRole: 'Roofing Specialist',
  sampleMarketer: { name: 'Alex Nunez', phone: '704-437-9875' },
})

/** Name printed on the completion certificate's signature line. */
export const ORIGINAL_CERTIFICATE_SIGNER = 'Nathan Hall'

export const ORIGINAL_CONTRACT_TERMS: Readonly<ContractTermsSet> = Object.freeze({
  installation: INSTALLATION_TERMS,
  contingency: CONTINGENCY_TERMS,
  repair: REPAIR_TERMS,
})

/**
 * The exact JSON the seed stores in the original company's `orgs.brand_kit` (logo paths in its own storage folder). Plain data:
 * the parity test compares it with the JSON literal in the data-fix file.
 */
export function originalBrandKitSeed(orgId: string): Record<string, unknown> {
  return JSON.parse(
    JSON.stringify({
      version: 1,
      contractTerms: ORIGINAL_CONTRACT_TERMS,
      proposalCopy: ORIGINAL_PROPOSAL_COPY,
      printCard: ORIGINAL_PRINT_CARD,
      certificateSigner: ORIGINAL_CERTIFICATE_SIGNER,
      documentLogo: `org/${orgId}/logo-document.png`,
      reportLogo: `org/${orgId}/logo-report.png`,
      whatsNewShots: true,
    })
  )
}
