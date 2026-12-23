/**
 * "Send schedule" (2026-12-22): the ONLY way a crew or sub without the app is emailed or texted about a schedule change. A person
 * sees who gets what, then taps. Changes come from the `send` rows of `schedule_notices` (what each crew was last told).
 * A text goes only when the company's texting is ready AND that number has a recorded OK (lib/sms/gate.ts); otherwise email.
 * Claimed by deleting the rows first, so two taps send once; a failed send puts them back.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { hourInZone } from '@/lib/customer-messages'
import { getCrmEmailFrom } from '@/lib/crm-email-from'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { isDemoOrg } from '@/lib/demo-org'
import { pickValidEmail } from '@/lib/email-address'
import { loadOrgFeatures } from '@/lib/org-features'
import { labelOfWork } from '@/lib/schedule-crew-alerts'
import { changeLine, currentViews, NOTICE_COLUMNS, recordSend, sameView, toldView, type CrewView, type NoticeRow } from '@/lib/schedule-notices'
import { ymdInZone } from '@/lib/service-plans'
import { getMailTransport } from '@/lib/setter-email'
import { checkSmsRecipient, outsideSmsFloor } from '@/lib/sms/gate'
import { loadOrgSms, smsNotReadyReason } from '@/lib/sms/org-sms'
import { normalizeUsPhone } from '@/lib/sms/phone'
import { getSmsProvider, priceMicros } from '@/lib/sms/provider'
import { logUsage } from '@/lib/sms/usage'
import { assertNoSupportSend } from '@/lib/support/send-guard'
import { orgDb } from '@/lib/supabase/org-db'

export type SendPreview = {
  subId: string
  name: string
  /** null = no way to reach them (no email, and no text allowed). */
  channel: 'text' | 'email' | null
  to: string | null
  /** One per change: the work order and the words shown for it. */
  items: Array<{ id: string; line: string }>
}

/** What the person saw and is sending: nothing else goes, whatever changed since. */
export type ListedCrew = { subId: string; items: ReadonlyArray<{ id: string; line: string }> }

type Sub = { id: string; company_name: string | null; phone: string | null; email: string | null; scheduling_email?: string | null }
type Planned = SendPreview & { rows: NoticeRow[] }

async function plan(admin: SupabaseClient, orgId: string, now: Date): Promise<Planned[]> {
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('schedule_notices').select(NOTICE_COLUMNS).eq('channel', 'send').limit(1000)
  if (error) {
    if (error.code === '42P01' || error.code === 'PGRST205') return []
    throw new Error(error.message)
  }
  const rows = (data ?? []) as NoticeRow[]
  if (!rows.length) return []
  const crewIds = Array.from(new Set(rows.map((r) => r.sub_id)))
  const [{ data: subs }, { data: members }, view] = await Promise.all([
    db.from('sub_contractors').select('id, company_name, phone, email, scheduling_email').in('id', crewIds),
    db.from('crew_members').select('sub_id, user_id').in('sub_id', crewIds),
    currentViews(admin, orgId, rows),
  ])
  // Crews with someone in the app are told by push.
  const inApp = new Set(((members ?? []) as Array<{ sub_id: string; user_id: string | null }>).filter((m) => m.user_id).map((m) => m.sub_id))
  const zone = await loadOrgTimeZone(admin, orgId)
  const textsOn =
    (await loadOrgFeatures(admin, orgId)).texting === true &&
    !smsNotReadyReason(await loadOrgSms(admin, orgId)) &&
    getSmsProvider()?.canSend() === true &&
    !outsideSmsFloor(hourInZone(now, zone)) &&
    !(await isDemoOrg(admin, orgId, { failClosed: true }))

  const out: Planned[] = []
  for (const sub of (subs ?? []) as Sub[]) {
    if (inApp.has(sub.id)) continue
    const mine = rows.filter((r) => r.sub_id === sub.id)
    const changed: Array<{ told: CrewView; next: CrewView; id: string }> = mine.map((r) => ({ told: toldView(r), next: view(r), id: r.work_order_id })).filter((c) => !sameView(c.told, c.next))
    if (!changed.length) continue
    changed.sort((a, b) => (a.next.day ?? a.told.day ?? '').localeCompare(b.next.day ?? b.told.day ?? ''))
    const items: SendPreview['items'] = []
    for (const c of changed) items.push({ id: c.id, line: changeLine(await labelOfWork(admin, orgId, c.id), c.told, c.next) })
    const phone = normalizeUsPhone(sub.phone ?? '')
    const canText = textsOn && !!phone && (await checkSmsRecipient(admin, orgId, phone, now)).ok
    const email = pickValidEmail(sub.scheduling_email) ?? pickValidEmail(sub.email)
    out.push({ subId: sub.id, name: sub.company_name ?? 'Crew', channel: canText ? 'text' : email ? 'email' : null, to: canText ? phone : email, items, rows: mine })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

export async function previewScheduleSends(admin: SupabaseClient, orgId: string, now: Date = new Date()): Promise<SendPreview[]> {
  return (await plan(admin, orgId, now)).map(({ rows: _rows, ...p }) => p)
}

export type SendResult = { sent: string[]; failed: Array<{ name: string; reason: string }> }

/** Send the listed changes: only those crews and lines, and only while they still read the same. */
export async function sendSchedule(admin: SupabaseClient, orgId: string, actorId: string, listed: readonly ListedCrew[], now: Date = new Date()): Promise<SendResult> {
  await assertNoSupportSend('schedule_send', { orgId })
  const db = orgDb(admin, orgId)
  const planned = (await plan(admin, orgId, now)).filter((p) => listed.some((l) => l.subId === p.subId))
  const out: SendResult = { sent: [], failed: [] }
  const today = ymdInZone(now, await loadOrgTimeZone(admin, orgId))
  const { data: org } = await admin.from('orgs').select('name').eq('id', orgId).maybeSingle()
  const company = ((org as { name?: string | null } | null)?.name ?? '').trim()
  for (const p of planned) {
    if (!p.channel || !p.to) {
      out.failed.push({ name: p.name, reason: 'No email on file, and texting them is not set up' })
      continue
    }
    const seen = listed.filter((l) => l.subId === p.subId).flatMap((l) => l.items)
    const items = p.items.filter((i) => seen.some((x) => x.id === i.id && x.line === i.line))
    if (!items.length) {
      out.failed.push({ name: p.name, reason: 'Changed since you looked. Check the list and send again' })
      continue
    }
    const lines = items.map((i) => i.line)
    // A change nobody saw stays for the next list; rows that net to nothing are cleared along the way.
    const unseen = new Set(p.items.filter((i) => !items.includes(i)).map((i) => i.id))
    const claimed: NoticeRow[] = []
    for (const r of p.rows.filter((row) => !unseen.has(row.work_order_id))) {
      const { data: gone } = await db.from('schedule_notices').delete().eq('work_order_id', r.work_order_id).eq('sub_id', r.sub_id).eq('channel', 'send').eq('updated_at', r.updated_at).select('work_order_id')
      if ((gone as unknown[] | null)?.length) claimed.push(r)
    }
    if (!claimed.length) continue // someone else just sent it
    const text = `${company ? `${company}: ` : ''}your schedule changed.\n${lines.join('\n')}`
    try {
      if (p.channel === 'text') {
        const from = (await loadOrgSms(admin, orgId))?.e164
        const provider = getSmsProvider()
        if (!from || !provider) throw new Error('Texting is not ready')
        const res = await provider.send({ from, to: p.to, text, idempotencyKey: `schedule-${p.subId}-${now.getTime()}` })
        if (!res.ok) throw new Error(res.error)
        await logUsage(admin, orgId, { direction: 'out', kind: 'schedule', segments: res.segments ?? 1, costMicros: res.costMicros ?? priceMicros('out', res.segments ?? 1, provider.id), providerMessageId: res.providerMessageId, at: now })
      } else {
        if (!process.env.SMTP_HOST) throw new Error('Email is not set up')
        await getMailTransport(orgId).sendMail({ from: await getCrmEmailFrom(orgId, admin), to: p.to, subject: `${company ? `${company}: ` : ''}schedule change`, text })
      }
    } catch (e) {
      if (claimed.length) await db.from('schedule_notices').upsert(claimed, { onConflict: 'org_id,work_order_id,sub_id,channel' })
      out.failed.push({ name: p.name, reason: e instanceof Error ? e.message : 'Could not send' })
      continue
    }
    await recordSend(admin, orgId, { kind: p.channel, sub_id: p.subId, sent_to: p.to, summary: lines.join(' | ').slice(0, 1000), sent_by: actorId, on_date: today })
    out.sent.push(p.name)
  }
  return out
}
