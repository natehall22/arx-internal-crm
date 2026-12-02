import { NextRequest, NextResponse } from 'next/server'
import { PRODUCT_NAME } from '@/lib/product'
import { AI_ASSISTANT_NOT_AVAILABLE, resolveAiChatClient, userHasAiEnabled } from '@/lib/ai/chat-access'
import { checkAiAccess, streamAi } from '@/lib/ai/door'
import { chatTask } from '@/lib/ai/tasks'
import {
  AI_CHAT_MAX_MESSAGE_LENGTH,
  aiChatAggregatesEnabled,
  isValidAiContextId,
  normalizeAiChatMessages,
} from '@/lib/ai/chat-constants'
import { getAiChatAggregateAppendix } from '@/lib/ai/chat-aggregates'
import { getAiChatRecordContextAppendix } from '@/lib/ai/chat-record-context'
import { getAiChatRecordUrlAppendix } from '@/lib/ai/chat-record-url'
import { getInsuranceClaimBenchmarkAppendix } from '@/lib/ai/insurance-claim-benchmarks'
import { formatAiChatSseEvent } from '@/lib/ai/chat-stream'
import {
  buildAiChatSystemPrompt,
  generateContextualSuggestions,
  getNavigationFallbackResponse,
} from '@/lib/ai/crm-navigation-guide'
import type { createRequestScopedClient } from '@/lib/supabase/request-client'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { createServiceClient } from '@/lib/supabase/service'

/** Above the chat task timeout (60 s), so the stream ends and is settled/audited by the door, not cut by the platform. */
export const maxDuration = 90

interface Message {
  role: 'user' | 'assistant'
  content: string
}


function normalizeClientContext(context: unknown) {
  if (!context || typeof context !== 'object' || Array.isArray(context)) {
    return { type: 'general' as const, id: undefined }
  }

  const raw = context as { type?: unknown; id?: unknown }
  const type = typeof raw.type === 'string' ? raw.type : 'general'
  const id = typeof raw.id === 'string' && isValidAiContextId(raw.id) ? raw.id : undefined

  const allowedTypes = new Set(['lead', 'opportunity', 'project', 'job', 'general'])
  return {
    type: allowedTypes.has(type) ? type : 'general',
    id,
  }
}

async function persistAiConversation(
  supabase: ReturnType<typeof createRequestScopedClient>,
  params: {
    orgId: string
    userId: string
    contextType: string
    contextId?: string
    messages: Message[]
    conversationId: string | null
  }
): Promise<string | null> {
  const conversationData = {
    org_id: params.orgId,
    user_id: params.userId,
    context_type: params.contextType,
    context_id: params.contextId ?? null,
    messages: normalizeAiChatMessages(params.messages),
    updated_at: new Date().toISOString(),
  }

  let savedConversationId = params.conversationId

  if (savedConversationId) {
    const { data: updated, error: updateError } = await supabase
      .from('ai_conversations')
      .update(conversationData)
      .eq('id', savedConversationId)
      .eq('user_id', params.userId)
      .eq('org_id', params.orgId)
      .select('id')
      .maybeSingle()

    if (updateError) {
      console.error('AI conversation update failed:', updateError)
      savedConversationId = null
    } else if (!updated?.id) {
      savedConversationId = null
    }
  }

  if (!savedConversationId) {
    const { data: newConv, error: insertError } = await supabase
      .from('ai_conversations')
      .insert(conversationData)
      .select('id')
      .single()

    if (insertError || !newConv?.id) {
      console.error('AI conversation insert failed:', insertError)
      savedConversationId = null
    } else {
      savedConversationId = newConv.id
    }
  }

  return savedConversationId
}

function createChatStreamingResponse(
  tokens: AsyncGenerator<string, void, undefined>,
  persist: (assistantResponse: string) => Promise<string | null>
): Response {
  const encoder = new TextEncoder()
  let assistantResponse = ''
  let closed = false

  const stream = new ReadableStream({
    async start(controller) {
      const send = (payload: string) => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(payload))
        } catch {
          closed = true
        }
      }

      try {
        for await (const token of tokens) {
          assistantResponse += token
          send(formatAiChatSseEvent({ type: 'token', content: token }))
        }

        if (!assistantResponse) {
          assistantResponse =
            'Sorry, I could not generate a response. Please try again.'
          send(formatAiChatSseEvent({ type: 'token', content: assistantResponse }))
        }

        const savedConversationId = await persist(assistantResponse)
        send(
          formatAiChatSseEvent({
            type: 'done',
            conversationId: savedConversationId,
            response: assistantResponse,
          })
        )
      } catch (error) {
        console.error('AI chat stream error:', error)
        send(formatAiChatSseEvent({ type: 'error', error: 'Failed to process request' }))
      } finally {
        if (!closed) controller.close()
      }
    },
    // The person closed the chat / navigated away: stop the AI stream (the door books what was spent and audits).
    cancel() {
      closed = true
      void tokens.return(undefined)
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  })
}

export async function POST(request: NextRequest) {
  let profile: {
    org_id: string
    role: string
    full_name: string | null
    id: string
    custom_role_id?: string | null
  }
  let supabase: ReturnType<typeof createRequestScopedClient>
  let userId: string

  try {
    const resolved = await resolveAiChatClient()
    profile = resolved.profile
    supabase = resolved.supabase
    userId = resolved.authUser.id
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unauthorized'
    if (message === 'Account disabled') {
      return NextResponse.json({ error: 'Account disabled' }, { status: 403 })
    }
    if (message === AI_ASSISTANT_NOT_AVAILABLE) {
      return NextResponse.json({ error: 'AI assistant is not available for your account yet.' }, { status: 403 })
    }
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const admin = createServiceClient()
  const caller = { userId, profile }
  const effectivePermissions = await resolveEffectivePermissionNames(admin, profile.id, profile)

  try {
    const body = await request.json()
    const { message, context: rawContext, conversationId } = body ?? {}

    if (!message || typeof message !== 'string' || !message.trim()) {
      return NextResponse.json({ error: 'Message is required' }, { status: 400 })
    }

    const trimmedMessage = message.trim()
    if (trimmedMessage.length > AI_CHAT_MAX_MESSAGE_LENGTH) {
      return NextResponse.json(
        { error: `Message too long (max ${AI_CHAT_MAX_MESSAGE_LENGTH} characters)` },
        { status: 400 }
      )
    }

    // The door's own checks, before any record is read (company switch, the person's switch, kill switch, demo status).
    const access = await checkAiAccess(chatTask, caller, admin)
    if (access?.code === 'feature_off') {
      return NextResponse.json({ error: 'AI assistant is not available for your account yet.' }, { status: 403 })
    }
    if (access?.code === 'role_off') {
      return NextResponse.json({ error: access.message }, { status: 403 })
    }
    if (access?.code === 'user_off') {
      return NextResponse.json(
        {
          error: 'AI assistant is not enabled. Enable it in Settings.',
          needsEnable: true,
        },
        { status: 403 }
      )
    }

    const context = normalizeClientContext(rawContext)

    const salesDocAccessBarred = await resolveSalesDocAccessBarred(admin, profile.id, profile)
    // Own money stays visible (a rep's own commission; the value of a deal they can open - record access is deal-scoped).
    // Company financials (profit, other people's pay) never reach the assistant: its context carries none.

    const recordAccess = {
      role: profile.role,
      fullAccess: effectivePermissions.fullAccess,
      permissionNames: effectivePermissions.permissionNames,
      redactOpportunityFinancials: salesDocAccessBarred || !!effectivePermissions.denied?.has('reports:financials'),
    }

    const recordContextAppendix =
      (await getAiChatRecordContextAppendix(
        supabase,
        profile.org_id,
        context,
        recordAccess
      )) + getAiChatRecordUrlAppendix(context, recordAccess)

    let aggregateContextAppendix = ''
    if (aiChatAggregatesEnabled()) {
      aggregateContextAppendix = await getAiChatAggregateAppendix(supabase, {
        orgId: profile.org_id,
        userId: profile.id,
        role: profile.role,
        fullAccess: effectivePermissions.fullAccess,
        permissionNames: effectivePermissions.permissionNames,
        redactFinancials: salesDocAccessBarred,
      })
    }

    const systemPrompt = buildAiChatSystemPrompt({
      fullName: profile.full_name || 'User',
      role: profile.role,
      recordContextAppendix,
      aggregateContextAppendix,
      insuranceBenchmarkAppendix: getInsuranceClaimBenchmarkAppendix(trimmedMessage),
    })

    let conversation: { messages?: unknown } | null = null
    if (typeof conversationId === 'string' && isValidAiContextId(conversationId)) {
      const { data } = await supabase
        .from('ai_conversations')
        .select('messages')
        .eq('id', conversationId)
        .eq('user_id', profile.id)
      .eq('org_id', profile.org_id)
        .maybeSingle()
      conversation = data
    }

    const messages: Message[] = normalizeAiChatMessages(conversation?.messages)
    messages.push({ role: 'user', content: trimmedMessage })

    const savedConversationIdSeed =
      typeof conversationId === 'string' && isValidAiContextId(conversationId)
        ? conversationId
        : null

    // The navigation guide is a FALLBACK for when no model is reachable, not a pre-filter: the model is always TRIED
    // first (through the AI door), and a kill switch, a spend limit, a missing key, a 429 or an outage degrades to the
    // route-verified navigation guide rather than a bare error, so questions the CRM can answer offline keep working.
    if (!access) {
      const run = await streamAi(chatTask, caller, async () => ({
        input: { systemPrompt, messages },
        recordIds: context.id ? [context.id] : [],
      }))
      if (run.ok) {
        return createChatStreamingResponse(run.tokens, async (assistantResponse) => {
          const persistedMessages: Message[] = [...messages, { role: 'assistant', content: assistantResponse }]
          return persistAiConversation(supabase, {
            orgId: profile.org_id,
            userId: profile.id,
            contextType: context.type,
            contextId: context.id,
            messages: persistedMessages,
            conversationId: savedConversationIdSeed,
          })
        })
      }
      if (run.code === 'user_off' || run.code === 'feature_off' || run.code === 'role_off') {
        return NextResponse.json({ error: run.message, ...(run.code === 'user_off' ? { needsEnable: true } : {}) }, { status: 403 })
      }
      console.error('AI chat: model unavailable, using navigation fallback', run.code)
    }

    // generateLegacyFallbackResponse already tries getNavigationFallbackResponse first.
    const assistantResponse = generateLegacyFallbackResponse(trimmedMessage, context, profile.role)

    messages.push({ role: 'assistant', content: assistantResponse })

    const savedConversationId = await persistAiConversation(supabase, {
      orgId: profile.org_id,
      userId: profile.id,
      contextType: context.type,
      contextId: context.id,
      messages,
      conversationId: savedConversationIdSeed,
    })

    return NextResponse.json({
      response: assistantResponse,
      conversationId: savedConversationId,
    })
  } catch (error) {
    console.error('AI chat error:', error)
    return NextResponse.json({ error: 'Failed to process request' }, { status: 500 })
  }
}

function generateLegacyFallbackResponse(
  message: string,
  context: { type: string; id?: string },
  role: string
): string {
  const navigation = getNavigationFallbackResponse(message, role, context)
  if (navigation) return navigation

  const lowerMessage = message.toLowerCase()
  const jobUrl =
    context.type === 'job' && context.id ? `/ops/jobs/${context.id}` : '/ops/jobs/[id]'

  if (lowerMessage.includes('lead') || context.type === 'lead') {
    if (lowerMessage.includes('follow up') || lowerMessage.includes('next step')) {
      return `For this lead:
1. Call during business hours if you have not reached them
2. Schedule an inspection from the lead page if they are interested
3. Log notes after each touch
4. Check lead source when tailoring your approach`
    }
    if (lowerMessage.includes('convert')) {
      return `To convert this lead to an opportunity:
1. Schedule an inspection from the lead detail page
2. The system creates an opportunity when the inspection is set
3. You can also convert manually from the lead detail page`
    }
  }

  if (lowerMessage.includes('opportunity') || context.type === 'opportunity') {
    if (lowerMessage.includes('close') || lowerMessage.includes('won')) {
      return `To close this opportunity:
1. Open the opportunity at /opportunities/[id]
2. Send or upload the signed contract
3. When won, a project and ops job are created automatically`
    }
  }

  if (context.type === 'job') {
    const lower = message.toLowerCase()
    const jobRelated =
      /\b(labor|material|cost|photo|crew|sub|status|order|permit|financial|file|tab|job|work order)\b/.test(
        lower
      ) || /\b(where|how|what|next)\b/.test(lower)

    if (jobRelated) {
      return `For this ops job (${jobUrl}):
- **Labor cost** → Materials tab → + Add a cost, type Labor (no separate Labor Cost box)
- **Materials** → Materials tab → + Add a cost, type Materials
- **Cost lines** (permit, dump, misc) → Photos & files tab → Job Files Workspace
- **Crew / sub** → Overview tab → Schedule now or Reassign crew or sub
- **Work orders** → Financials tab → Work Orders card`
    }
  }

  return `I can help you navigate ${PRODUCT_NAME}. Ask things like:
- "Where do I enter labor cost?"
- "How do I schedule an inspection?"
- "Where are my commissions?"
- "How does a lead become an ops job?"

Enable AI in Settings → AI Assistant if you have not already.`
}

export async function GET(request: NextRequest) {
  let profile: { id: string; org_id: string; role: string; custom_role_id?: string | null }

  try {
    const resolved = await resolveAiChatClient()
    profile = resolved.profile
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unauthorized'
    if (message === AI_ASSISTANT_NOT_AVAILABLE) {
      return NextResponse.json({ error: 'AI assistant is not available for your account yet.' }, { status: 403 })
    }
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (!(await userHasAiEnabled(profile.id))) {
    return NextResponse.json({ suggestions: [] })
  }

  const { searchParams } = new URL(request.url)
  const contextType = searchParams.get('context_type')
  const contextId = searchParams.get('context_id')

  return NextResponse.json({
    suggestions: generateContextualSuggestions(contextType, contextId),
  })
}
