import type { SupabaseClient } from '@supabase/supabase-js'

import { escapeHtml } from '@/lib/html'
import { getOrgBrandResult } from '@/lib/org-brand'
import { sendPasswordResetEmail, type PasswordResetResult } from '@/lib/password-reset-email'

/**
 * THE invite for a new team member (Users screen Add User by anyone but an owner, and the AI connector's add_team_member): a
 * set-your-password link in the company's name. Moved word for word out of lib/ai-connector/tools/team.ts. Mail errors throw.
 */
export async function sendTeamInviteEmail(admin: SupabaseClient, args: { orgId: string; email: string }): Promise<PasswordResetResult> {
  const brand = await getOrgBrandResult(admin, args.orgId)
  const company = brand.ok && brand.brand.name.trim() ? brand.brand.name.replace(/[\r\n]+/g, ' ').trim().slice(0, 80) : ''
  return sendPasswordResetEmail(admin, {
    orgId: args.orgId,
    email: args.email,
    subject: company ? `You have been added to ${company}` : 'You have been added to the team',
    button: 'Set your password',
    intro: `You have been added to ${company ? escapeHtml(company) : 'your company\u2019s'} team in the CRM. Use the button below to set your password, then sign in.`,
    // Supabase sets one link lifetime for the whole project (no per-link expiry), so the way back is Forgot password.
    note: 'This link expires in 1 hour. After that, use \u201cForgot password\u201d on the sign-in page with this email to get a new one.',
  })
}
