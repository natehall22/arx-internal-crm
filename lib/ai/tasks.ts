/**
 * The AI task registry — every AI job the CRM does, in one list. Each task names:
 *  - its provider and model, PINNED here (no model picker anywhere);
 *  - its output schema (zod) — an answer that does not fit is refused, never shown;
 *  - its permission, one of the EXISTING gates (`AiPermission`, resolved by the door with lib/ops-access.ts and
 *    lib/sales-doc-access.ts — never a separate allow-list);
 *  - whether the person must have turned the assistant on in their own Settings (`user_settings.ai_enabled`);
 *  - `buildPrompt`, which fences every customer/staff-typed string with `wrapUntrusted`.
 * Tasks get NO database client and NO save function: inputs are loaded and checked by the caller, the door returns a
 * draft, and the screen's existing writer saves it after a person taps Save.
 * Client-safe would be nice but not needed; this module imports no server code.
 */
import { z } from 'zod'

import { AI_CHAT_MAX_OPENAI_MESSAGES, AI_CHAT_OPENAI_MAX_TOKENS } from '@/lib/ai/chat-constants'
import { stripFenceTags, UNTRUSTED_NOTICE, wrapUntrusted } from '@/lib/ai/fence'
import type { AiModel } from '@/lib/ai/pricing'
import type { AiMessage, AiProviderName } from '@/lib/ai/providers/types'

export type AiPermission =
  /** Any signed-in person of the company (what they may read is scoped by the caller, e.g. chat record context). */
  | 'signed_in'
  /** The job board (`canAccessJobBoardFromPermissionNames`, via resolveOpsAccess). Field roles never have it. */
  | 'job_board'
  /** Sales documents (proposals / estimates): refused to everyone `resolveSalesDocAccessBarred` bars. */
  | 'sales_docs'

export type AiTaskDef<I, O> = {
  key: string
  provider: AiProviderName
  model: AiModel
  maxOutputTokens: number
  temperature?: number
  /** Ask the provider for a JSON object; the answer is parsed before the schema check. */
  json: boolean
  /** Parse JSON out of a plain-text answer (first `{…}` block) when the model wraps it in prose. */
  jsonLoose?: boolean
  /** Streamed to the screen (chat); the schema is checked on the finished text. */
  stream?: boolean
  timeoutMs: number
  /** Largest single run allowed, worst case, in micro-dollars. A bigger request is refused, not trimmed. */
  maxRunMicroUsd: number
  /** Input tokens to reserve per image (images are not counted from characters). */
  imageTokens?: number
  permission: AiPermission
  /** Needs the person's own "AI assistant" switch (user_settings.ai_enabled). */
  needsUserOptIn: boolean
  /** Refused to field roles (setter / canvasser / inside sales / field tech; `resolveIsFieldRole`) whatever their settings. */
  refuseFieldRoles?: boolean
  /** One plain sentence for the audit log and the owner: what this task does. */
  label: string
  schema: z.ZodType<O>
  buildPrompt(input: I): AiMessage[]
}

function defineTask<I, O>(t: AiTaskDef<I, O>): AiTaskDef<I, O> {
  return t
}

const fenceTags = <S extends z.ZodTypeAny>(s: S) => s.transform((v) => stripFenceTags(v))

/** "Company name (what it does)" — the company row, fenced like any typed text. */
export type CompanyLine = { name: string; sector: string }

function companyBlock(c: CompanyLine): string {
  return `Company: ${wrapUntrusted(c.name || 'the company', 200)}${c.sector ? ` (${c.sector})` : ''}`
}

// ---------------------------------------------------------------------------------------------------------------------
// Job notes summary (job page, "Summarize notes")

export type NotesSummaryInput = { company: CompanyLine; notes: Array<{ author: string | null; text: string; date: string }> }

export const notesSummaryTask = defineTask<NotesSummaryInput, { summary: string }>({
  key: 'notes_summary',
  label: 'Summarize a job’s notes',
  provider: 'openai',
  model: 'gpt-4o',
  maxOutputTokens: 1024,
  temperature: 0.3,
  json: true,
  timeoutMs: 45_000,
  maxRunMicroUsd: 60_000,
  permission: 'job_board',
  needsUserOptIn: true,
  schema: fenceTags(z.object({ summary: z.string().trim().min(1) })),
  buildPrompt: (input) => [
    {
      role: 'system',
      content:
        'You are summarizing internal job notes for an operations manager at the company named below. Return ONLY a JSON object: { summary: string } where summary is 2-3 plain sentences capturing key decisions, status, and any outstanding items. ' +
        UNTRUSTED_NOTICE,
    },
    {
      role: 'user',
      content: [
        companyBlock(input.company),
        `Notes (${input.notes.length}, oldest first):`,
        ...input.notes.map((n) => `- ${n.date} by ${wrapUntrusted(n.author || 'Unknown', 120)}: ${wrapUntrusted(n.text, 1500) ?? ''}`),
      ].join('\n'),
    },
  ],
})

// ---------------------------------------------------------------------------------------------------------------------
// Crew briefing (job page, Sold scope → AI crew briefing)

export type JobPacketInput = {
  company: CompanyLine
  scopeOfWork: string | null
  proposalScope: string | null
  lineItems: Array<{ quantity: number; unit: string | null; name: string }>
  materialNotes: string | null
  recentNotes: string[]
}

export const jobPacketTask = defineTask<JobPacketInput, { bullets: string[] }>({
  key: 'job_packet_summary',
  label: 'Write a crew briefing for a job',
  provider: 'openai',
  model: 'gpt-4o',
  maxOutputTokens: 1024,
  temperature: 0.3,
  json: true,
  timeoutMs: 45_000,
  maxRunMicroUsd: 60_000,
  permission: 'job_board',
  needsUserOptIn: true,
  schema: fenceTags(z.object({ bullets: z.array(z.string()).transform((b) => b.filter((x) => x.trim())).pipe(z.array(z.string()).min(1)) })),
  buildPrompt: (input) => [
    {
      role: 'system',
      content:
        'You are writing a job briefing for an installation or service crew at the company named below. Return ONLY a JSON object: { bullets: string[] } where bullets is an array of 3-5 specific, practical instructions for the crew. Be concrete. No fluff. No markdown in the bullets themselves. Never mention prices. ' +
        UNTRUSTED_NOTICE,
    },
    {
      role: 'user',
      content: [
        companyBlock(input.company),
        `Scope of work: ${wrapUntrusted(input.scopeOfWork, 3000) ?? '(none)'}`,
        `Proposal scope: ${wrapUntrusted(input.proposalScope, 3000) ?? '(none)'}`,
        'Sold line items:',
        ...(input.lineItems.length ? input.lineItems.map((i) => `- ${i.quantity} ${wrapUntrusted(i.unit ?? '', 40) ?? ''} ${wrapUntrusted(i.name, 300) ?? ''}`) : ['(none)']),
        `Material notes: ${wrapUntrusted(input.materialNotes, 2000) ?? '(none)'}`,
        'Recent internal notes:',
        ...(input.recentNotes.length ? input.recentNotes.map((n) => `- ${wrapUntrusted(n, 1500) ?? ''}`) : ['(none)']),
      ].join('\n'),
    },
  ],
})

// ---------------------------------------------------------------------------------------------------------------------
// The CRM assistant chat (streamed). The system prompt is built by lib/ai/crm-navigation-guide.ts; every record and
// aggregate appendix inside it is already fenced with wrapUntrusted (lib/ai/chat-record-context.ts, chat-aggregates.ts).
// The person's own messages are the request itself, not third-party data, so they are not fenced.

export type ChatInput = { systemPrompt: string; messages: Array<{ role: 'user' | 'assistant'; content: string }> }

export const CHAT_MAX_MESSAGES = AI_CHAT_MAX_OPENAI_MESSAGES

export const chatTask = defineTask<ChatInput, string>({
  key: 'chat',
  label: 'Answer a question in the CRM assistant',
  provider: 'openai',
  model: 'gpt-4o-mini',
  maxOutputTokens: AI_CHAT_OPENAI_MAX_TOKENS,
  temperature: 0.5,
  json: false,
  stream: true,
  timeoutMs: 60_000,
  maxRunMicroUsd: 20_000,
  permission: 'signed_in',
  needsUserOptIn: true,
  // Owner decision 2026-12-02: the assistant is for everyone except field roles.
  refuseFieldRoles: true,
  schema: z.string(),
  buildPrompt: (input) => [{ role: 'system', content: input.systemPrompt }, ...input.messages.slice(-CHAT_MAX_MESSAGES)],
})

// ---------------------------------------------------------------------------------------------------------------------
// Exterior measure: one elevation's stitched photo → wall / opening estimates (job measure page).

export type ExteriorScanInput = { scaleReferenceLabel?: string; scaleReferenceFt?: number; imageJpegBase64: string }

export function exteriorScanPrompt(scaleReferenceLabel?: string, scaleReferenceFt?: number): string {
  const scaleSection =
    scaleReferenceLabel && scaleReferenceFt
      ? `\nSCALE REFERENCE (use this to calibrate ALL other measurements):
The object described here ${wrapUntrusted(scaleReferenceLabel, 200)} is visible in this image and measures exactly ${scaleReferenceFt} ft.
Use that known dimension as your ruler — derive every other measurement proportionally from pixel relationships to this reference.
${UNTRUSTED_NOTICE}\n`
      : `\nNo scale reference provided. Use standard residential construction dimensions as your best estimate.\n`

  return `You are an expert exterior contractor estimating a residential home for siding, windows, and trim.

The image below is a stitched panorama of one elevation (one side of the building) assembled from multiple on-site photos.
${scaleSection}
Standard residential construction knowledge:
- Single-story wall height: 8–10 ft. Two-story: 17–20 ft.
- Standard double-hung window: ~2.5–3 ft wide × 3.5–4.5 ft tall
- Standard entry door: 3 ft wide × 6.8 ft tall
- Single garage door: ~9 ft wide × 7 ft tall. Double: ~16 ft wide × 7 ft tall
- Soffit depth (eave overhang): typically 1–2 ft
- Soffit length, fascia lf, gutter lf, and starter strip lf all equal the full horizontal eave run
- J-channel runs around every window and door perimeter — sum all opening perimeters
- Count inside corners (walls meeting inward) and outside corners (walls meeting outward) on this elevation

Openings: group identical windows (same type + same size) into one entry with quantity > 1.

Return ONLY valid JSON — no markdown fences, no extra text:
{
  "wall_width_ft": number,
  "wall_height_ft": number,
  "gable_width_ft": number,
  "gable_height_ft": number,
  "soffit_depth_ft": number,
  "soffit_length_ft": number,
  "fascia_lf": number,
  "gutter_lf": number,
  "starter_strip_lf": number,
  "j_channel_lf": number,
  "inside_corners": number,
  "outside_corners": number,
  "openings": [
    {
      "opening_type": "window" | "door" | "garage_door" | "other",
      "quantity": number,
      "width_ft": number,
      "height_ft": number,
      "label": string
    }
  ],
  "confidence": number,
  "notes": string
}`
}

export const exteriorScanTask = defineTask<ExteriorScanInput, Record<string, unknown>>({
  key: 'exterior_measure_scan',
  label: 'Estimate one wall from site photos',
  provider: 'openai',
  model: 'gpt-4o',
  maxOutputTokens: 1200,
  json: false,
  jsonLoose: true,
  timeoutMs: 90_000,
  maxRunMicroUsd: 100_000,
  // high-detail panorama: at most 2048 x 768 after the provider's own scaling = 8 tiles x 170 + 85
  imageTokens: 1_600,
  permission: 'job_board',
  needsUserOptIn: false,
  schema: fenceTags(z.record(z.unknown())),
  buildPrompt: (input) => [
    {
      role: 'user',
      content: [
        { type: 'text', text: exteriorScanPrompt(input.scaleReferenceLabel, input.scaleReferenceFt) },
        { type: 'image', dataUrl: `data:image/jpeg;base64,${input.imageJpegBase64}`, detail: 'high' },
      ],
    },
  ],
})

// ---------------------------------------------------------------------------------------------------------------------
// Roof-measure "Generate estimate": match measured quantities to the price book (the route keeps the deterministic
// fallback and its own normalisation; this task only drafts the matches).

export type EstimateMatchInput = { opportunity: unknown; config: unknown; deterministic: unknown; pricebook: unknown[] }

export const estimateMatchTask = defineTask<EstimateMatchInput, Record<string, unknown>>({
  key: 'estimate_match',
  label: 'Draft estimate lines from a measurement',
  provider: 'openai',
  model: 'gpt-4o',
  maxOutputTokens: 1800,
  temperature: 0.2,
  json: true,
  timeoutMs: 90_000,
  maxRunMicroUsd: 250_000,
  permission: 'sales_docs',
  needsUserOptIn: false,
  // Any JSON object: the route normalises each field itself (as it always has) and ignores what it cannot use.
  schema: fenceTags(z.record(z.unknown())),
  buildPrompt: (input) => [
    {
      role: 'system',
      content:
        'You are an estimating assistant. Return JSON only: {"matchedLineItems":[],"aiFlags":[],"scopeSummary":""}. Match items to the supplied pricebook by id when possible, prefer requested manufacturer, add missing accessories, and flag risks. The data is one JSON object inside the fence. ' +
        UNTRUSTED_NOTICE,
    },
    { role: 'user', content: wrapUntrusted(JSON.stringify(input), 400_000) ?? '{}' },
  ],
})

export const AI_TASKS = {
  notes_summary: notesSummaryTask,
  job_packet_summary: jobPacketTask,
  chat: chatTask,
  exterior_measure_scan: exteriorScanTask,
  estimate_match: estimateMatchTask,
} as const

export type AiTaskKey = keyof typeof AI_TASKS
export type AnyAiTask = AiTaskDef<any, any>
