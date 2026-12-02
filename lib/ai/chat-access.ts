/**
 * Who may open the CRM assistant (chat, its saved conversations, feedback). Replaces the old 3-email allow-list
 * (lib/ai/chat-allowlist.ts, deleted 2026-12-02): the company's `aiTasks` switch decides, then each person's own
 * "AI assistant" switch (user_settings.ai_enabled, read by the door's `userAiEnabled`). What the assistant may read is
 * still scoped by the person's own permissions (lib/ai/chat-record-context.ts). The model call itself goes through the
 * AI door (lib/ai/door.ts), which re-checks all of this and adds the spend limits.
 */
import { requireAuthApi } from '@/lib/auth'
import { userAiEnabled } from '@/lib/ai/door'
import { chatTask } from '@/lib/ai/tasks'
import { resolveIsFieldRole } from '@/lib/effective-permissions'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { createRequestScopedClient, getRequestAccessToken } from '@/lib/supabase/request-client'
import { createServiceClient } from '@/lib/supabase/service'

export const AI_ASSISTANT_NOT_AVAILABLE = 'AI assistant not available'

/**
 * Is the assistant offered to this person (Settings tab, Ask AI)? The company has AI on and, per the owner (2026-12-02),
 * the person is not a field role (setter / canvasser / inside sales / field tech, the ONE resolver `resolveIsFieldRole`).
 * The door refuses the same people on every chat call (`chatTask.refuseFieldRoles`).
 */
export async function aiAssistantAvailable(profile: { role: string; org_id: string; custom_role_id?: string | null }): Promise<boolean> {
  if (!(await isOrgFeatureOn(profile.org_id, 'aiTasks'))) return false
  if (chatTask.refuseFieldRoles && (await resolveIsFieldRole(createServiceClient(), profile))) return false
  return true
}

/**
 * Signed in + the assistant is offered to this person (company switch, not a field role). Throws 'Unauthorized' / 'Account disabled' (from requireAuthApi) or
 * AI_ASSISTANT_NOT_AVAILABLE. The request-scoped (RLS) client is what the chat tables are read and written with.
 */
export async function resolveAiChatClient() {
  const auth = await requireAuthApi()
  if (!(await aiAssistantAvailable(auth.profile))) throw new Error(AI_ASSISTANT_NOT_AVAILABLE)
  const accessToken = getRequestAccessToken()
  if (!accessToken) throw new Error('Unauthorized')
  return { authUser: auth.authUser, profile: auth.profile, supabase: createRequestScopedClient(accessToken) }
}

/** The person's own switch (fails closed). */
export async function userHasAiEnabled(userId: string): Promise<boolean> {
  return userAiEnabled(createServiceClient(), userId)
}
