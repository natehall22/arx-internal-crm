/**
 * draft_saved_form (owner, 2026-12-21): a person who may create saved forms on the screen can have their own AI write one. The AI
 * PREPARES (title + sections of wording + who signs, optionally starting from a starter form); the person approves on
 * /ai-changes/<id>; the save is `createSavedForm` (lib/signing/saved-forms.ts), the same writer the Forms screen uses, behind the
 * same door (`savedFormRefusal`: not a field role, `teams:manage`, company switch on), re-checked at approval. It only saves a
 * form to the company's saved forms: it never sends anything to anyone.
 */
import { z } from 'zod'

import { writeTool } from '@/lib/ai-connector/changes'
import { ToolError, type ChangePreview, type ToolContext } from '@/lib/ai-connector/tools/types'
import { getDocumentBrand } from '@/lib/org-brand'
import { loadOrgProfile } from '@/lib/org-profile'
import { cleanFormDoc, FORM_LIMITS, type FormDoc } from '@/lib/signing/form-pdf'
import { createSavedForm, savedFormRefusal } from '@/lib/signing/saved-forms'
import { blankLabels, filledStarter, findStarter, initialSenderBlanks, missingBrand, missingBrandMessage, starterSummaries, type FormSigner } from '@/lib/signing/starter-forms'

const section = z.object({ heading: z.string().max(FORM_LIMITS.maxHeading * 2).optional(), body: z.string().max(FORM_LIMITS.maxBody * 2) }).strict()
const signer = z.object({ label: z.string().min(1).max(40), company: z.boolean().optional(), initials: z.boolean().optional() }).strict()

export const draftSavedFormSchema = z
  .object({
    title: z.string().min(1).max(240),
    starter: z.string().max(60).optional(),
    sections: z.array(section).max(FORM_LIMITS.maxSections).optional(),
    signers: z.array(signer).min(1).max(FORM_LIMITS.maxSigners).optional(),
    sender_blanks: z.array(z.string().max(FORM_LIMITS.maxBlankLabel)).max(FORM_LIMITS.maxBlanks).optional(),
  })
  .strict()
type Args = z.infer<typeof draftSavedFormSchema>

const REFUSED = 'Only people who can create saved forms in the app (Forms) can do this, and the company must have "send your own documents" turned on.'

/** Args -> the clean form, exactly what will be rendered. Deterministic for the same args and company (brand + profile). */
async function buildDoc(ctx: ToolContext, a: Args): Promise<FormDoc> {
  if (!ctx.profile || ctx.profile.org_id !== ctx.orgId) throw new ToolError('denied', REFUSED, 'no_permission')
  const me = { id: ctx.userId, role: ctx.profile.role, custom_role_id: ctx.profile.custom_role_id }
  if (await savedFormRefusal(ctx.admin, ctx.orgId, me)) throw new ToolError('denied', REFUSED, 'no_permission')
  let sections = a.sections
  let signers: FormSigner[] | undefined = a.signers
  let notice = false
  let explicitSender: readonly string[] | undefined = a.sender_blanks
  if (a.starter) {
    const st = findStarter(a.starter, (await loadOrgProfile(ctx.admin, ctx.orgId)).id)
    if (!st) throw new ToolError('bad_input', `No starter form called "${a.starter.slice(0, 60)}". Starters: ${starterSummaries().map((s) => s.id).join(', ')}.`, 'starter_unknown')
    const d = await getDocumentBrand(ctx.admin, ctx.orgId)
    const brand = { name: d.legalName || d.name, addressLine: d.addressLine, phone: d.phone }
    const missing = missingBrand(st, brand)
    if (missing.length) throw new ToolError('bad_input', missingBrandMessage(missing), 'company_details_missing')
    const filled = filledStarter(st, brand)
    // The door-sale notice's legal wording is locked: sections the AI gives are ignored for it.
    sections = st.notice ? filled.sections : sections ?? filled.sections.map((s) => ({ heading: s.heading, body: s.body }))
    explicitSender = explicitSender ?? st.sender
    // The door-sale notice keeps its own signer and layout (two bold copies).
    signers = st.notice ? st.signers : signers ?? st.signers
    notice = st.notice === true
  }
  if (!sections || sections.length === 0) throw new ToolError('bad_input', 'Give the wording as sections (a heading and text each), or name a starter form.', 'no_sections')
  const finalSigners = signers ?? [{ label: 'Customer' }]
  const senderBlanks = initialSenderBlanks(sections.map((s) => s.body).join('\n'), finalSigners, explicitSender)
  const doc = cleanFormDoc({ title: a.title, sections, signers: finalSigners, notice, senderBlanks })
  if ('error' in doc) throw new ToolError('bad_input', doc.error, 'bad_form')
  return doc
}

function previewOf(doc: FormDoc): ChangePreview {
  const words = doc.sections.map((s) => s.body).join('\n')
  const sender = new Set(doc.senderBlanks ?? [])
  const fills = blankLabels(words, doc.signers, sender)
  const ours = blankLabels(words, doc.signers, sender, 'sender')
  const primary = (doc.signers.find((s) => !s.company) ?? doc.signers[0]).label
  return {
    title: 'Create a saved form',
    lines: [
      { label: 'Form name', value: doc.title },
      { label: 'Who signs', value: doc.signers.map((s) => `${s.label}${s.company ? ' (your company, signs last)' : ''}${s.initials ? ', initials every page' : ''}`).join('; ') },
      { label: 'Fields', value: `Each signer gets a signature, printed name and date at the end.${fills.length ? ` The ${primary.toLowerCase()} fills in: ${fills.join(', ')}.` : ''}${ours.length ? ` Your side fills in before sending (the signer cannot change it): ${ours.join(', ')}.` : ''}` },
      // Labels are fixed words (the AI sees labels unfenced); the heading the AI or a starter wrote goes in the fenced value.
      ...doc.sections.map((s, i) => ({ label: `Section ${i + 1}`, value: s.heading ? `${s.heading}\n${s.body}` : s.body })),
    ],
    links: [{ label: 'Open Forms', path: '/signing#templates' }],
    recordIds: [],
    warnings: ['This only saves the form to your saved forms. Nothing is sent to anyone.', 'Starter wording is a starting point. Have your attorney review contracts before use.'],
  }
}

export const draftSavedFormTool = writeTool({
  name: 'draft_saved_form',
  title: 'Create a saved form',
  description:
    `Creates a saved form (a document people can later send for signature from Forms) from wording you write: a title, sections (heading + text), and who signs (default one "Customer"; add {"label":"Company","company":true} for the company's own countersignature; "initials": true puts an initials box on every page). Each signer gets a signature, printed name and date at the end. Write blanks in brackets: "[Customer name]" (signer label + " name") and "[Date]" are filled automatically; "[Transaction date]" and "[Cancel-by date]" are filled when the signer signs; any other [blank] becomes a box the first signer types into, unless your company fills it in. Blanks for money, dates, rates, terms or the description of work are filled by the company when it sends the form (the signer cannot change them); name the blanks your company fills in "sender_blanks" to choose them yourself. Optionally start from a starter form by id (${starterSummaries().map((s) => s.id).join(', ')}); sections you give replace its wording. Never sends anything.`,
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', maxLength: 120 },
      starter: { type: 'string', maxLength: 60, description: 'Optional starter form id.' },
      sections: { type: 'array', maxItems: FORM_LIMITS.maxSections, items: { type: 'object', properties: { heading: { type: 'string', maxLength: FORM_LIMITS.maxHeading }, body: { type: 'string', maxLength: FORM_LIMITS.maxBody } }, required: ['body'], additionalProperties: false } },
      sender_blanks: { type: 'array', maxItems: FORM_LIMITS.maxBlanks, items: { type: 'string', maxLength: FORM_LIMITS.maxBlankLabel }, description: 'Optional: the [blank] labels your company fills in before sending. Default: money, dates, rates, terms and descriptions of work.' },
      signers: { type: 'array', maxItems: FORM_LIMITS.maxSigners, items: { type: 'object', properties: { label: { type: 'string', maxLength: 40 }, company: { type: 'boolean' }, initials: { type: 'boolean' } }, required: ['label'], additionalProperties: false } },
    },
    required: ['title'],
    additionalProperties: false,
  },
  schema: draftSavedFormSchema,
  write: {
    async prepare(ctx, a) {
      return previewOf(await buildDoc(ctx, a))
    },
    async apply(ctx, a) {
      const doc = await buildDoc(ctx, a)
      const made = await createSavedForm(ctx.admin, { orgId: ctx.orgId, me: { id: ctx.userId, role: ctx.profile.role, custom_role_id: ctx.profile.custom_role_id } }, { kind: 'text', doc })
      if (!made.ok) {
        if (made.status === 403) throw new ToolError('denied', REFUSED, 'no_permission')
        throw new ToolError(made.status >= 500 ? 'unavailable' : 'bad_input', 'The form could not be saved. Try again, or make it on the Forms screen.', 'save_failed')
      }
      // Fixed words only: this summary reaches the AI unfenced (confirm_change).
      return { summary: 'Saved form created. It is ready to send from Forms.', links: [{ label: 'Open Forms', path: '/signing#templates' }], recordIds: [made.id] }
    },
  },
})
