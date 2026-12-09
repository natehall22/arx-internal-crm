/** Tell the company a customer wrote to them — from their portal or by text (email to the company inbox AND the customer's owner; never throws — the message is already saved). */
import type { SupabaseClient } from '@supabase/supabase-js'

import { tryOrgAppUrl } from '@/lib/company-links'
import { canBeInspector } from '@/lib/checkups'
import { pickDefaultDealRow } from '@/lib/customer-file/default-deal'
import { resolveCompanyInboxEmail, resolveCompanyRecipient } from '@/lib/company-recipient'
import { escapeHtml } from '@/lib/html'
import { getCrmEmailFrom, getMailTransport } from '@/lib/setter-email'
import { orgDb } from '@/lib/supabase/org-db'

/**
 * The customer's owner = the owner (`opportunities.owner_user_id`) of the deal the Customer File opens on (`pickDefaultDealRow`: the active
 * deal, else the newest; the "closer" line on the Sales tab). Only an ACTIVE user of this company with an email counts (`resolveCompanyRecipient`
 * validates it; its "longest-standing admin" fallback is refused here: no owner means inbox only). Null on any failure.
 */
async function customerOwnerEmail(admin: SupabaseClient, orgId: string, customerId: string): Promise<string | null> {
  try {
    const { data } = await orgDb(admin, orgId).from('opportunities').select('id, status, owner_user_id, created_at').eq('customer_id', customerId).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(50)
    const deal = pickDefaultDealRow((data ?? []) as Array<{ status: string | null; owner_user_id: string | null }>)
    const ownerId = deal?.owner_user_id
    if (!ownerId) return null
    // A field role (canvasser, setter, inside sales ...) is never told: the reply-to is the customer, and it would hand them the thread. ONE rule: lib/checkups.ts.
    if (!(await canBeInspector(admin, orgId, ownerId))) return null
    const r = await resolveCompanyRecipient(admin, orgId, [ownerId], 'portal message owner')
    return r && r.id === ownerId ? r.email : null
  } catch (e) {
    console.error('customerOwnerEmail failed', e)
    return null
  }
}

export async function notifyCompanyOfPortalMessage(admin: SupabaseClient, orgId: string, customerId: string, body: string, via: 'portal' | 'text' = 'portal'): Promise<void> {
  try {
    if (!process.env.SMTP_HOST || !(await getCrmEmailFrom(orgId))) return
    const inbox = await resolveCompanyInboxEmail(admin, orgId, 'portal message')
    const owner = await customerOwnerEmail(admin, orgId, customerId)
    // One send per address, the inbox first; the owner only when it is a different address.
    const recipients = [inbox, owner && owner.toLowerCase() !== (inbox ?? '').toLowerCase() ? owner : null].filter((v): v is string => !!v)
    if (recipients.length === 0) return
    const { data } = await orgDb(admin, orgId).from('customers').select('name, phone, email').eq('id', customerId).maybeSingle()
    const c = (data ?? {}) as { name?: string | null; phone?: string | null; email?: string | null }
    const base = await tryOrgAppUrl(orgId, 'portal message notice')
    const link = base ? `${base}/c/${customerId}` : null
    const who = c.name || 'A customer'
    const lines = [via === 'text' ? `${who} sent a text message.` : `${who} sent a message from their customer account.`, body, [c.phone, c.email].filter(Boolean).join(' · ')].filter(Boolean)
    const from = await getCrmEmailFrom(orgId)
    const mail = {
      from,
      ...(c.email ? { replyTo: c.email } : {}),
      subject: via === 'text' ? `Text from ${who}` : `Message from ${who}`,
      html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;color:#111827;">${lines.map((l) => `<p style="font-size:15px;margin:0 0 10px;white-space:pre-wrap;">${escapeHtml(l)}</p>`).join('')}${link ? `<p><a href="${escapeHtml(link)}">Open in the CRM</a></p>` : ''}</div>`,
      text: [...lines, link ?? ''].join('\n\n'),
    }
    // Separate sends: one address failing never stops the other.
    for (const to of recipients) {
      try {
        await getMailTransport(orgId).sendMail({ ...mail, to })
      } catch (e) {
        console.error('portal message email failed for one recipient', e)
      }
    }
  } catch (e) {
    console.error('notifyCompanyOfPortalMessage failed', e)
  }
}
