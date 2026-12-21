/**
 * Starter forms (owner, 2026-12-21): built-in wording a company can turn into a saved form when it has no PDF of its own yet.
 * Client-safe, pure. A starter is title + sections of text + who signs. The owner edits the text, then the save renders it to a
 * PDF with the fields placed (`lib/signing/form-pdf.ts`) and stores it as an ordinary saved form (`signature_templates`), so
 * sending and signing are the one engine as always.
 *
 * Wording rules: plain and industry-neutral (no trade words: the roofing-words ratchet scans this file), the company's own brand
 * only (`{company}` / `{companyAddress}` / `{companyPhone}` are filled from the company's brand when the editor opens), blanks in
 * [Square brackets]. A blank left in the saved text becomes a box the first signer fills in, except [<Signer> name] (that
 * signer's name, filled for them) and [Date] (the date signed, filled for them). See `fieldForBlank` in form-pdf.ts.
 */
import { ROOFING_WARRANTY_SECTION } from '@/lib/signing/starter-forms-roofing'

export type FormSection = { heading: string; body: string }
export type FormSigner = { label: string; company?: boolean; initials?: boolean }
export type StarterForm = {
  id: string
  title: string
  summary: string
  signers: FormSigner[]
  sections: FormSection[]
  /** The door-sale Notice of Cancellation: all text bold and at least 10 pt, printed twice (two copies). */
  notice?: boolean
}

const CUSTOMER: FormSigner = { label: 'Customer' }
const COMPANY: FormSigner = { label: 'Company', company: true }
const CLAIMANT: FormSigner = { label: 'Contractor or supplier' }

const LIEN_INTRO = (kind: 'progress' | 'final') =>
  `Owner: [Owner name]\nProperty address: [Property address]\nPaid by: {company}\n${kind === 'progress' ? 'Work through date: [Through date]\n' : ''}Amount of this payment: [Amount]`

function lien(id: string, title: string, conditional: boolean, kind: 'progress' | 'final'): StarterForm {
  const scope = kind === 'progress' ? 'for labor, services, equipment and materials furnished through the work through date above' : 'for all labor, services, equipment and materials furnished to the property'
  const release = conditional
    ? `When the signer has received the payment above and it has cleared, the signer waives and releases all lien rights and rights to make a demand for payment against the property and the owner ${scope}. This waiver takes effect only when the payment is received in good funds.`
    : `The signer has received the payment above in full. The signer waives and releases all lien rights and rights to make a demand for payment against the property and the owner ${scope}.`
  const keep =
    kind === 'progress'
      ? 'This waiver does not cover retainage, extra work not yet paid, or work furnished after the work through date.'
      : 'The signer confirms that everyone the signer hired for this work (laborers, suppliers and lower-tier subcontractors) has been paid in full or will be paid from this payment.'
  return {
    id,
    title,
    summary: `${conditional ? 'Takes effect once the payment clears' : 'For a payment already received'}${kind === 'progress' ? ', for one progress payment' : ', for the final payment'}.`,
    signers: [CLAIMANT],
    sections: [
      { heading: 'Payment', body: LIEN_INTRO(kind) },
      { heading: conditional ? 'Conditional waiver and release' : 'Unconditional waiver and release', body: release },
      { heading: kind === 'progress' ? 'What is not waived' : 'Payment of others', body: keep },
      { heading: 'Signer', body: 'Company or business name of signer: [Signer business name]\nThe person signing below is authorized to sign for the signer.' },
    ],
  }
}

/** Every starter, in the order the list shows them. Brand tokens are filled by `fillBrand`. */
const STARTERS: readonly StarterForm[] = [
  {
    id: 'change-order',
    title: 'Change order',
    summary: 'A change to the scope or price of signed work, with the new total.',
    signers: [CUSTOMER, COMPANY],
    sections: [
      { heading: 'Project', body: 'Customer: [Customer name]\nProperty address: [Address]\nOriginal agreement date: [Agreement date]' },
      { heading: 'Change in work', body: '[Description of the change]' },
      { heading: 'Change in price', body: 'Original contract price: [Original price]\nThis change adds or subtracts: [Change amount]\nNew contract total: [New total]' },
      { heading: 'Schedule', body: 'This change moves the expected completion date by: [Days or "no change"]' },
      { heading: 'Terms', body: 'All other terms of the original agreement stay the same. This change order becomes part of that agreement once signed by the customer and {company}.' },
    ],
  },
  {
    id: 'work-authorization',
    title: 'Work authorization',
    summary: 'Permission to start work at the property.',
    signers: [CUSTOMER, COMPANY],
    sections: [
      { heading: 'Property', body: 'Customer: [Customer name]\nProperty address: [Address]' },
      { heading: 'Work authorized', body: '[Description of work]' },
      { heading: 'Price and payment', body: 'Price: [Amount]\nPayment terms: [Payment terms]' },
      {
        heading: 'Permission to start',
        body: 'The customer authorizes {company} to begin the work described above and to have workers, equipment and materials at the property during working hours. The customer confirms they own the property or have the owner\u2019s permission to authorize this work.',
      },
      { heading: 'Access and site', body: 'The customer will give reasonable access to the work area, utilities and a place to stage materials. {company} will keep the site safe and clean up daily.' },
    ],
  },
  {
    id: 'completion-signoff',
    title: 'Completion sign-off',
    summary: 'The customer confirms the work is done to their satisfaction.',
    signers: [CUSTOMER],
    sections: [
      { heading: 'Project', body: 'Customer: [Customer name]\nProperty address: [Address]\nWork completed: [Description of work]' },
      { heading: 'Completion', body: 'The customer has walked the finished work with {company} and confirms it was completed to their satisfaction, and that the site was cleaned up.' },
      { heading: 'Items still to finish', body: 'Write "None" if nothing is left: [Punch list items]\n{company} will finish any items listed above within a reasonable time.' },
      { heading: 'Warranty', body: 'Warranty terms are as stated in the original agreement. Questions: {companyPhone}.' },
    ],
  },
  lien('lien-conditional-progress', 'Lien waiver: conditional, progress payment', true, 'progress'),
  lien('lien-unconditional-progress', 'Lien waiver: unconditional, progress payment', false, 'progress'),
  lien('lien-conditional-final', 'Lien waiver: conditional, final payment', true, 'final'),
  lien('lien-unconditional-final', 'Lien waiver: unconditional, final payment', false, 'final'),
  {
    id: 'subcontractor-agreement',
    title: 'Subcontractor agreement',
    summary: 'Scope, pay, coverage and W-9, independent contractor, safety and cleanup.',
    signers: [{ label: 'Subcontractor' }, COMPANY],
    sections: [
      { heading: 'Parties', body: 'This agreement is between {company} ("Company") and [Subcontractor business name] ("Subcontractor").' },
      { heading: 'Scope of work', body: 'Subcontractor will perform the work described on each job assigned by Company, to Company\u2019s specifications and all applicable codes. Typical work: [Type of work]' },
      { heading: 'Pay', body: 'Rate or split: [Rate or pay split]\nPaid: [Pay schedule]\nWork that must be redone because of Subcontractor\u2019s workmanship is fixed at no charge to Company.' },
      {
        heading: 'Coverage and W-9',
        body: 'Before starting any work, Subcontractor will give Company a signed W-9 and a certificate of general liability coverage of at least [Coverage amount] per occurrence, plus workers\u2019 compensation coverage where the law requires it. Subcontractor keeps this coverage in force the whole time it works for Company and tells Company right away if it lapses.',
      },
      {
        heading: 'Independent contractor',
        body: 'Subcontractor is an independent contractor, not an employee. Subcontractor controls how the work is done, supplies its own tools and workers, and is responsible for its own taxes, wages and benefits.',
      },
      { heading: 'Safety', body: 'Subcontractor follows all OSHA and local safety rules, provides its workers with the required safety equipment, and reports any injury or property damage to Company the same day.' },
      { heading: 'Cleanup', body: 'Subcontractor keeps each site clean and safe, removes its debris daily, and leaves the property as clean as it was found.' },
      { heading: 'Customers', body: 'Subcontractor represents Company on every job, treats customers with respect, and does not offer customers work outside this agreement.' },
      { heading: 'Term', body: 'Either party may end this agreement with written notice. Work already done is paid under this agreement.' },
    ],
  },
  {
    id: 'photo-release',
    title: 'Photo and marketing release',
    summary: 'Permission to use photos and video of the project.',
    signers: [CUSTOMER],
    sections: [
      { heading: 'Property', body: 'Customer: [Customer name]\nProperty address: [Address]' },
      {
        heading: 'Permission',
        body: 'The customer gives {company} permission to take photos and video of the work at the property and to use them on its website, social media, ads and printed materials, without payment.',
      },
      { heading: 'Privacy', body: '{company} will not show the house number, street sign, the people living there, or any personal information unless the customer agrees in writing.' },
      { heading: 'Changing your mind', body: 'The customer may withdraw this permission at any time by contacting {company} at {companyPhone}. Materials already printed or published may stay in use.' },
    ],
  },
  {
    id: 'hoa-request',
    title: 'HOA / architectural approval request',
    summary: 'Ask the HOA or architectural committee to approve the planned work.',
    signers: [{ label: 'Property owner' }],
    sections: [
      { heading: 'To', body: 'Association: [Association name]\nAttention: [Architectural committee or manager]' },
      { heading: 'Property', body: 'Owner: [Property owner name]\nProperty address: [Address]\nLot number: [Lot number]' },
      { heading: 'Requested work', body: '[Description of work]\nProduct, color and style: [Product, color, style]\nPlanned start date: [Start date]' },
      { heading: 'Contractor', body: '{company}\n{companyAddress}\n{companyPhone}' },
      { heading: 'Attachments', body: 'Attached as needed: product sheets, color samples, drawings or photos.' },
      { heading: 'Request', body: 'The owner asks the association to review and approve this request. Please send the decision to the owner and to {company}.' },
    ],
  },
  {
    id: 'warranty-transfer',
    title: 'Warranty transfer',
    summary: 'Move the workmanship warranty to a new owner when the property sells.',
    signers: [{ label: 'Current owner' }, { label: 'New owner' }, COMPANY],
    sections: [
      { heading: 'Property', body: 'Property address: [Address]\nOriginal completion date: [Completion date]\nSale or closing date: [Closing date]' },
      { heading: 'Owners', body: 'Current owner: [Current owner name]\nNew owner: [New owner name]\nNew owner phone and email: [New owner contact]' },
      {
        heading: 'Transfer',
        body: 'The current owner transfers the remaining {company} workmanship warranty on the work above to the new owner. The warranty keeps its original terms and end date; transfer does not restart or extend it.',
      },
      { heading: 'Approval', body: 'The transfer takes effect when {company} signs below. Transfer fee, if any: [Transfer fee]' },
    ],
  },
  {
    id: 'cancellation-notice',
    title: 'Notice of Cancellation (door-to-door sale)',
    summary: 'The 3-business-day cancellation notice for sales made at the customer\u2019s home. Printed twice, bold.',
    signers: [CUSTOMER],
    notice: true,
    sections: [
      { heading: 'NOTICE OF CANCELLATION', body: 'Date of transaction: [Date]' },
      {
        heading: '',
        body: 'You may CANCEL this transaction, without any penalty or obligation, within THREE BUSINESS DAYS from the above date.\n\nIf you cancel, any property traded in, any payments made by you under the contract or sale, and any negotiable instrument executed by you will be returned within TEN BUSINESS DAYS following receipt by the seller of your cancellation notice, and any security interest arising out of the transaction will be cancelled.\n\nIf you cancel, you must make available to the seller at your residence, in substantially as good condition as when received, any goods delivered to you under this contract or sale, or you may, if you wish, comply with the instructions of the seller regarding the return shipment of the goods at the seller\u2019s expense and risk.\n\nIf you do make the goods available to the seller and the seller does not pick them up within 20 days of the date of your notice of cancellation, you may retain or dispose of the goods without any further obligation. If you fail to make the goods available to the seller, or if you agree to return the goods to the seller and fail to do so, then you remain liable for performance of all obligations under the contract.',
      },
      {
        heading: '',
        body: 'To cancel this transaction, mail or deliver a signed and dated copy of this cancellation notice, or any other written notice, or send a telegram, to {company}, at {companyAddress}, NOT LATER THAN MIDNIGHT OF [Cancel-by date].',
      },
      { heading: '', body: 'I HEREBY CANCEL THIS TRANSACTION.\n\nDate: ____________________\n\nBuyer\u2019s signature: ________________________________' },
    ],
  },
  {
    id: 'blank',
    title: 'Blank form',
    summary: 'Write your own wording.',
    signers: [CUSTOMER],
    sections: [{ heading: '', body: 'Customer: [Customer name]\nProperty address: [Address]\n\n[Your wording]' }],
  },
]

/** A [blank] in the wording. */
export const BLANK_RE = /\[([^\]\n[]{1,60})\]/g

/**
 * THE rule for what a [blank] becomes (the PDF renderer and the editor's "fills in" line both read it): "[<Signer> name]" = that
 * signer's printed name, "[Date]" = the date signed (both filled in for the signer), anything else = a box the first non-company
 * signer types into.
 */
export function blankKind(label: string, signers: readonly Pick<FormSigner, 'label'>[]): { kind: 'name'; signerIndex: number } | { kind: 'date' | 'text' } {
  const l = label.trim().toLowerCase()
  const i = signers.findIndex((s) => l === `${s.label.trim().toLowerCase()} name`)
  if (i >= 0) return { kind: 'name', signerIndex: i }
  return { kind: l === 'date' ? 'date' : 'text' }
}

/** The distinct blanks the signer will type into (for the editor). */
export function blankLabels(text: string, signers: readonly Pick<FormSigner, 'label'>[]): string[] {
  const out: string[] = []
  for (const m of Array.from(text.matchAll(BLANK_RE))) {
    const label = m[1].trim()
    if (blankKind(label, signers).kind === 'text' && !out.includes(label)) out.push(label)
  }
  return out
}

export type StarterSummary = Pick<StarterForm, 'id' | 'title' | 'summary'>

/** Industry variants only where the wording really differs (roofing: the manufacturer warranty registration on a warranty transfer). */
function forProfile(s: StarterForm, profileId: string | null | undefined): StarterForm {
  if (profileId === 'roofing' && s.id === 'warranty-transfer') return { ...s, sections: [...s.sections.slice(0, 3), ROOFING_WARRANTY_SECTION, ...s.sections.slice(3)] }
  return s
}

export function starterSummaries(): StarterSummary[] {
  return STARTERS.map(({ id, title, summary }) => ({ id, title, summary }))
}

export function findStarter(id: unknown, profileId: string | null | undefined): StarterForm | null {
  const s = STARTERS.find((x) => x.id === id)
  return s ? forProfile(s, profileId) : null
}

export type StarterBrand = { name: string; addressLine: string; phone: string }

/** Fill the brand tokens; a blank brand value becomes a [blank] the owner can type over (never another company's words). */
export function fillBrand(text: string, b: StarterBrand): string {
  return text
    .replace(/\{company\}/g, b.name.trim() || '[Company name]')
    .replace(/\{companyAddress\}/g, b.addressLine.trim() || '[Company address]')
    .replace(/\{companyPhone\}/g, b.phone.trim() || '[Company phone]')
}

export function filledStarter(s: StarterForm, b: StarterBrand): StarterForm {
  return { ...s, sections: s.sections.map((x) => ({ heading: fillBrand(x.heading, b), body: fillBrand(x.body, b) })) }
}
