/**
 * Approve in the AI chat (owner decision 2026-12-23, Nathan: "the approve having to bounce to the CRM is a pain").
 *
 * MCP elicitation, spec 2026-07-28 multi round-trip requests (MRTR): a change tool PREPARES the change exactly as before (a
 * pending `ai_changes` row + the review link), then — only when the call declares form elicitation, the tool is low risk
 * and the company allows it in chat — answers `input_required` with ONE form ("Approve" / "Decline") for the PERSON. Their
 * AI app shows that form to them; their answer comes back on the app's retry of the same call (`inputResponses`) with our
 * signed `requestState`. The model never answers: it cannot set `inputResponses` / `requestState` (they are request
 * params set by the app, not tool arguments; every tool schema is `.strict()`), there is no approve tool, and
 * `confirm_change` only reports. On Approve we call the SAME engine as the review page (`approveChange`: same person, same
 * connection, within the change's window, once, permission and preview re-checked, audit row). No form support, a
 * high-risk change, or the company switched it off → the review link, as before. The link keeps working either way.
 *
 * Trust note: this trusts the person's AI app to show the form to a human (the MCP spec requires clients to). The review
 * page trusts only the person's own browser session. That trade is the owner's decision, limited to low-risk changes.
 */
import { createHmac } from 'node:crypto'

import type { SupabaseClient } from '@supabase/supabase-js'

import { approveChange, declineChange, REVIEW_PATH } from '@/lib/ai-connector/changes'
import { chatApproveToolsOf, isLowRiskChange } from '@/lib/ai-connector/change-risk'
import { hashArgs, safeEqual } from '@/lib/ai-connector/crypto'
import type { ChangeLookup } from '@/lib/ai-connector/changes'
import { ToolError, type ChangePreview, type ToolContext, type ToolResult } from '@/lib/ai-connector/tools/types'

/** The one protocol version that carries per-call capabilities and MRTR. Older versions never get a form. */
export const MRTR_PROTOCOL_VERSION = '2026-07-28'
/** How long the app may take to bring the person's answer back (Claude: plan for 90 s, accept for at least 4 minutes). */
export const CHAT_ANSWER_TTL_MS = 10 * 60 * 1000
export const CHAT_INPUT_KEY = 'approve'
const MAX_MESSAGE = 3_900

type Meta = Record<string, unknown> | undefined

/** Does THIS call say its app can show a form? (`{}` = form only, per the spec.) Read on every call. */
export function callAcceptsForm(meta: Meta): boolean {
  if (!meta || meta['io.modelcontextprotocol/protocolVersion'] !== MRTR_PROTOCOL_VERSION) return false
  const caps = meta['io.modelcontextprotocol/clientCapabilities'] as { elicitation?: Record<string, unknown> } | undefined
  const e = caps?.elicitation
  if (!e || typeof e !== 'object' || Array.isArray(e)) return false
  return Object.keys(e).length === 0 || 'form' in e
}

export async function loadChatApproveTools(admin: SupabaseClient, orgId: string): Promise<string[]> {
  const { data } = await admin.from('orgs').select('tools:settings->aiConnector->chatApproveTools').eq('id', orgId).maybeSingle()
  return chatApproveToolsOf((data as { tools?: unknown } | null)?.tools)
}

/** May this change be approved in chat for this company right now? Low-risk allow-list AND the company's own list. */
export async function chatApproveAllowed(admin: SupabaseClient, orgId: string, tool: string, load = loadChatApproveTools): Promise<boolean> {
  if (!isLowRiskChange(tool)) return false
  return (await load(admin, orgId)).includes(tool)
}

function stateSecret(): string {
  const base = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!base) throw new Error('chat approval: server key not configured')
  return createHmac('sha256', base).update('ai-connector-chat-approve-v1').digest('hex')
}

type StatePayload = { c: string; g: string; u: string; o: string; t: string; h: string; e: number }

/** Signed (HMAC) and bound to the change, the connection, the person, the company, the tool, the exact arguments and a short window. */
export function signChatState(p: StatePayload): string {
  const b64 = Buffer.from(JSON.stringify(p)).toString('base64url')
  return `${b64}.${createHmac('sha256', stateSecret()).update(b64).digest('base64url')}`
}

/** The state back from the app: attacker-controlled until this says otherwise. */
export function verifyChatState(raw: unknown, expect: { grantId?: string; userId: string; orgId: string; tool: string; args: unknown; now: number }): { changeId: string } | null {
  if (typeof raw !== 'string' || raw.length > 2_000) return null
  const [b64, sig] = raw.split('.')
  if (!b64 || !sig) return null
  if (!safeEqual(sig, createHmac('sha256', stateSecret()).update(b64).digest('base64url'))) return null
  let p: Partial<StatePayload>
  try {
    p = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8')) as Partial<StatePayload>
  } catch {
    return null
  }
  if (!expect.grantId || p.g !== expect.grantId || p.u !== expect.userId || p.o !== expect.orgId || p.t !== expect.tool) return null
  if (typeof p.e !== 'number' || p.e <= expect.now || typeof p.c !== 'string' || p.h !== hashArgs(expect.args)) return null
  return { changeId: p.c }
}

/** One paragraph of plain text for the person (the app shows it as is). */
export function approveMessage(preview: ChangePreview): string {
  const lines = preview.lines.map((l) => `${l.label}: ${l.value}`).join('. ')
  const warn = preview.warnings && preview.warnings.length ? ` Note: ${preview.warnings.join(' ')}` : ''
  const text = `Approve this change? ${preview.summary ?? preview.title}. ${lines}.${warn} Nothing is saved until you choose Approve. Changes that move money, change contract terms or message a customer are never approved in chat: they open a sign-in page.`
  return text.replace(/\s+/g, ' ').slice(0, MAX_MESSAGE)
}

/** The `input_required` result: one form, one required choice (no default, so nothing is pre-approved). */
export function inputRequiredFor(changeId: string, preview: ChangePreview, ctx: ToolContext, toolName: string, args: unknown, now: number, expiresAtMs: number) {
  return {
    resultType: 'input_required',
    inputRequests: {
      [CHAT_INPUT_KEY]: {
        method: 'elicitation/create',
        params: {
          mode: 'form',
          message: approveMessage(preview),
          requestedSchema: {
            type: 'object',
            properties: {
              decision: {
                type: 'string',
                title: 'Your answer',
                oneOf: [
                  { const: 'approve', title: 'Approve: save it' },
                  { const: 'decline', title: "Decline: don't save" },
                ],
              },
            },
            required: ['decision'],
          },
        },
      },
    },
    requestState: signChatState({ c: changeId, g: ctx.grantId ?? '', u: ctx.userId, o: ctx.orgId, t: toolName, h: hashArgs(args), e: Math.min(expiresAtMs, now + CHAT_ANSWER_TTL_MS) }),
  }
}

export type ChatAnswer = 'approve' | 'decline' | 'none'

/** The person's answer as the app returned it. Anything but an explicit Approve is not an approval. */
export function readChatAnswer(responses: unknown): ChatAnswer {
  if (!responses || typeof responses !== 'object' || Array.isArray(responses)) return 'none'
  const r = (responses as Record<string, unknown>)[CHAT_INPUT_KEY] as { action?: unknown; content?: { decision?: unknown } } | undefined
  if (!r || typeof r !== 'object') return 'none'
  if (r.action === 'decline') return 'decline'
  if (r.action !== 'accept') return 'none'
  if (r.content?.decision === 'approve') return 'approve'
  if (r.content?.decision === 'decline') return 'decline'
  return 'none'
}

/**
 * The app's retry with the person's answer. Approve → the one engine (`approveChange`), recorded as approved in chat.
 * Decline → declined. Dismissed / no answer / not allowed any more → still waiting: the review link.
 */
export async function answerInChat(ctx: ToolContext, changeId: string, answer: ChatAnswer, toolName: string, lookup: ChangeLookup, allowed: boolean): Promise<ToolResult & { outcome: 'approved_in_chat' | 'declined_in_chat' | 'not_answered' }> {
  const link = `${ctx.origin ?? ''}${REVIEW_PATH(changeId)}`
  if (answer === 'decline') {
    await declineChange(ctx, changeId)
    return { outcome: 'declined_in_chat', data: { status: 'declined_by_the_person', change_id: changeId, next_step: 'The person declined in the chat. Nothing was saved. Only ask for it again if they want that.' } }
  }
  if (answer !== 'approve' || !allowed || !isLowRiskChange(toolName)) {
    return { outcome: 'not_answered', data: { status: 'waiting_for_the_person_to_approve_nothing_saved', change_id: changeId, review_link: link, next_step: `The person did not approve in the chat, so nothing was saved. Show them the link on its own line as "Tap to approve: ${link}" and say nothing is saved until they tap Approve.` } }
  }
  const out = await approveChange(ctx, changeId, lookup, { via: 'chat' })
  return { outcome: 'approved_in_chat', data: { ...out.data, status: 'saved_the_person_approved_in_chat', change_id: changeId }, recordIds: out.recordIds }
}

export { ToolError }
