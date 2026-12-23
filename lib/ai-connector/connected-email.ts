/**
 * "A new AI app was connected to your account": sent to the person every time an app finishes connecting, so a connection they did not
 * make (someone briefly at their screen or in their account) is noticed the same day. One email per connection. Never throws, never
 * blocks the sign-in; no email settings (or no address) = nothing is sent.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { WRITE_SCOPE } from '@/lib/ai-connector/config'
import { appLabelOf } from '@/lib/ai-connector/owner-alert'
import { tryOrgAppUrl } from '@/lib/company-links'
import { escapeHtml } from '@/lib/html'
import { getCrmEmailFrom, getMailTransport } from '@/lib/setter-email'
import { orgDb } from '@/lib/supabase/org-db'

export async function sendAiAppConnectedEmail(admin: SupabaseClient, a: { orgId: string; userId: string; clientId: string; scopes: readonly string[] }): Promise<boolean> {
  try {
    if (!process.env.SMTP_HOST) return false
    const { data } = await orgDb(admin, a.orgId).from('users').select('email').eq('id', a.userId).maybeSingle()
    const to = (data as { email?: string | null } | null)?.email
    const from = await getCrmEmailFrom(a.orgId)
    if (!to || !from) return false
    const app = await appLabelOf(admin, a.clientId)
    const base = await tryOrgAppUrl(a.orgId, 'AI app connected notice')
    const can = a.scopes.includes(WRITE_SCOPE) ? 'It can look up what you can see and prepare changes. Nothing is saved unless you approve it.' : 'It can look up what you can see. It cannot change anything.'
    await getMailTransport(a.orgId).sendMail({
      from,
      to,
      subject: 'A new AI app was connected to your account',
      html: `
        <p>${escapeHtml(app)} was just connected to your CRM account. ${can}</p>
        <p>If this was you, there is nothing to do.</p>
        <p>If it was not you, disconnect it now${base ? ` in <a href="${base}/settings?tab=connect">Settings, Connect your AI</a>` : ' under Settings, Connect your AI'}, then change your password with “Forgot password” on the sign-in page.</p>
      `,
    })
    return true
  } catch (e) {
    console.error('[ai-connector] connected email failed', e instanceof Error ? e.message : e)
    return false
  }
}
