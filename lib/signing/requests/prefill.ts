/**
 * Sender blanks (owner, 2026-12-21): a saved form may carry blanks the SENDER'S side fills before it goes out (prices, amounts,
 * rates, coverage, dates, the cancel-by day): fields with `sender: true`. THE one prefill mechanism, used by every send of a saved
 * form (single send and bulk): the values are stamped into a copy of the PDF with the same stamper a signed copy uses
 * (`stampSignedPdf`), and the sender fields are dropped, so signers see the words as part of the document and can never change
 * them. Fields with the same label get the same value (the notice's two copies print identical dates). `auto` values are computed
 * here, never typed: `today` = the send day in the company's zone, `cancelBy` = the third business day after it
 * (`cancelByYmd`, 16 CFR 429). A saved form with no sender fields is sent exactly as before (same file, no copy).
 */
import { randomUUID } from 'node:crypto'

import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { cancelByYmd, longDayLabel } from '@/lib/door-sale-cancel'
import { stampSignedPdf } from '@/lib/signing/requests/pdf'
import { adoptUploadedPdf, readStoredPdf } from '@/lib/signing/requests/store'
import { senderBlanks, type PlacedField, type SenderAuto } from '@/lib/signing/requests/types'
import { ymdInZone } from '@/lib/timezone'

/** Pure: the automatic values for a send day (YYYY-MM-DD in the company zone). */
export function autoSenderValue(auto: SenderAuto, sendYmd: string): string {
  return longDayLabel(auto === 'cancelBy' ? cancelByYmd(sendYmd) : sendYmd)
}

/**
 * Pure: every sender blank's value, or the first one missing. Typed values are trimmed and capped; `auto` values ignore anything
 * typed. A value with control characters is cleaned.
 */
export function resolveSenderValues(fields: readonly PlacedField[], typed: unknown, sendYmd: string): { ok: true; values: Map<string, string> } | { ok: false; error: string } {
  const given = typed && typeof typed === 'object' ? (typed as Record<string, unknown>) : {}
  const values = new Map<string, string>()
  for (const b of senderBlanks(fields)) {
    if (b.auto) { values.set(b.label, autoSenderValue(b.auto, sendYmd)); continue }
    // eslint-disable-next-line no-control-regex
    const v = String(given[b.label] ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120)
    if (!v) return { ok: false, error: `Fill in "${b.label}" before sending` }
    values.set(b.label, v)
  }
  return { ok: true, values }
}

export type PreparedSource = { ok: true; path: string; sha256: string; pageCount: number; fields: PlacedField[] } | { ok: false; error: string; status: number }

/**
 * The PDF + fields a send of this saved form uses. No sender fields: the template's own file and fields. Otherwise: a stamped copy
 * in the company's upload folder (checked like any upload) and only the signers' fields.
 */
export async function applySenderValues(
  admin: SupabaseClient,
  orgId: string,
  template: { source_path: string; source_sha256: string; page_count: number; fields: unknown },
  typed: unknown,
  now: Date = new Date(),
): Promise<PreparedSource> {
  const fields = (Array.isArray(template.fields) ? template.fields : []) as PlacedField[]
  if (!fields.some((f) => f.sender)) return { ok: true, path: template.source_path, sha256: template.source_sha256, pageCount: template.page_count, fields }
  const resolved = resolveSenderValues(fields, typed, ymdInZone(now, await loadOrgTimeZone(admin, orgId)))
  if (!resolved.ok) return { ok: false, error: resolved.error, status: 400 }
  const source = await readStoredPdf(admin, template.source_path)
  if (!source) return { ok: false, error: 'Could not open the saved form. Please try again.', status: 503 }
  const stamped = await stampSignedPdf(new Uint8Array(source), fields.filter((f) => f.sender).map((f) => ({ ...f, value: resolved.values.get(f.label as string) ?? '' })), [])
  const path = `org/${orgId}/signing/uploads/${randomUUID()}.pdf`
  const { error } = await admin.storage.from('files').upload(path, stamped, { contentType: 'application/pdf', upsert: false })
  if (error) return { ok: false, error: 'Could not prepare the form. Please try again.', status: 503 }
  const adopted = await adoptUploadedPdf(admin, orgId, path)
  if (!adopted.ok) return { ok: false, error: adopted.error, status: adopted.status }
  return { ok: true, path: adopted.path, sha256: adopted.sha256, pageCount: adopted.info.pageCount, fields: fields.filter((f) => !f.sender) }
}
