/**
 * THE saved-form writer (server only). Every way a saved form is made goes through `createSavedForm`: the screen's "New saved
 * form" (an uploaded PDF), a starter form the owner edited, and the AI connector's draft_saved_form (after the person approves).
 * One permission check (`savedFormRefusal`), one insert into `signature_templates`. A text form is rendered to a PDF
 * (`renderFormPdf`), stored in the company's own upload folder and then checked exactly like an upload (`adoptUploadedPdf`).
 */
import { randomUUID } from 'node:crypto'

import type { SupabaseClient } from '@supabase/supabase-js'

import { brandDocument, getOrgBrandResult } from '@/lib/org-brand'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { mayManageSavedForms } from '@/lib/signing/access'
import { cleanFormDoc, renderFormPdf } from '@/lib/signing/form-pdf'
import { adoptUploadedPdf } from '@/lib/signing/requests/store'
import { cleanFields, cleanRoles, cleanSigningOrder, LIMITS } from '@/lib/signing/requests/types'
import { loadSigningSettings } from '@/lib/signing/settings-server'

type Me = { id: string; role: string; custom_role_id?: string | null }
export type SavedFormRefusal = { status: number; error: string }

export const SAVED_FORM_FORBIDDEN = 'Only people who manage saved forms can create one.'
export const CUSTOM_DOCS_OFF = 'Sending your own documents is turned off for your company.'

/**
 * Never a person barred from sales documents (field roles; the staff signing door's rule); `mayManageSavedForms` (teams:manage AND
 * contracts:send, the Settings -> Forms rule); and the company's "send your own documents" switch on. A failed read refuses.
 */
export async function savedFormRefusal(admin: SupabaseClient, orgId: string, me: Me): Promise<SavedFormRefusal | null> {
  try {
    if (await resolveSalesDocAccessBarred(admin, me.id, me)) return { status: 403, error: SAVED_FORM_FORBIDDEN }
  } catch {
    return { status: 403, error: SAVED_FORM_FORBIDDEN }
  }
  if (!(await mayManageSavedForms(admin, me))) return { status: 403, error: SAVED_FORM_FORBIDDEN }
  if (!(await loadSigningSettings(admin, orgId)).customDocuments) return { status: 403, error: CUSTOM_DOCS_OFF }
  return null
}

export type SavedFormInput =
  | { kind: 'upload'; name: unknown; roles: unknown; fields: unknown; uploadPath: unknown; signingOrder?: unknown }
  | { kind: 'text'; doc: Parameters<typeof cleanFormDoc>[0] }

export type SavedFormResult = { ok: true; id: string; name: string } | ({ ok: false } & SavedFormRefusal)

const cleanName = (v: unknown) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, LIMITS.maxTitle)

export async function createSavedForm(admin: SupabaseClient, actor: { orgId: string; me: Me }, input: SavedFormInput): Promise<SavedFormResult> {
  const { orgId, me } = actor
  const refused = await savedFormRefusal(admin, orgId, me)
  if (refused) return { ok: false, ...refused }

  let name: string
  let uploadPath: string
  let roles: unknown
  let fields: unknown
  if (input.kind === 'upload') {
    name = cleanName(input.name)
    if (!name) return { ok: false, status: 400, error: 'Give the form a name' }
    uploadPath = String(input.uploadPath ?? '')
    roles = input.roles
    fields = input.fields
  } else {
    const doc = cleanFormDoc(input.doc)
    if ('error' in doc) return { ok: false, status: 400, error: doc.error }
    name = doc.title
    // The PDF carries this company's own letterhead only; if it cannot be read, refuse rather than print neutral defaults.
    const brand = await getOrgBrandResult(admin, orgId)
    if (!brand.ok) return { ok: false, status: 503, error: 'Could not read your company details. Please try again.' }
    const d = brandDocument(brand.brand)
    const rendered = await renderFormPdf(doc, { legalName: d.legalName || d.name, addressLine: d.addressLine, phone: d.phone, email: d.email })
    uploadPath = `org/${orgId}/signing/uploads/${randomUUID()}.pdf`
    const { error: upErr } = await admin.storage.from('files').upload(uploadPath, rendered.bytes, { contentType: 'application/pdf', upsert: false })
    if (upErr) return { ok: false, status: 500, error: 'Could not save the form. Please try again.' }
    roles = rendered.roles
    fields = rendered.fields
  }

  const stored = await adoptUploadedPdf(admin, orgId, uploadPath)
  if (!stored.ok) {
    // A PDF we rendered ourselves never stays behind (adopt removes bad bytes, but not one it could not read back).
    if (input.kind === 'text') await admin.storage.from('files').remove([uploadPath])
    return { ok: false, status: stored.status, error: stored.error }
  }
  // A PDF we rendered ourselves is removed again when the save fails (an upload keeps its old behaviour).
  const fail = async (status: number, error: string): Promise<SavedFormResult> => {
    if (input.kind === 'text') await admin.storage.from('files').remove([stored.path])
    return { ok: false, status, error }
  }
  const cleanR = cleanRoles(roles)
  if ('error' in cleanR) return fail(400, cleanR.error)
  const cleanF = cleanFields(fields, cleanR, stored.info.pageCount)
  if ('error' in cleanF) return fail(400, cleanF.error)
  // "Sign in order" rides in the ONE insert. Before migration 202612210010 the column is missing: everyone at once (the default)
  // saves without it; "Sign in order" is refused with nothing saved (same rule as the template PATCH).
  const order = input.kind === 'upload' && input.signingOrder !== undefined ? cleanSigningOrder(input.signingOrder) : undefined
  const row = { org_id: orgId, name, source_path: stored.path, source_sha256: stored.sha256, page_count: stored.info.pageCount, roles: cleanR, fields: cleanF, created_by: me.id }
  const insert = (r: Record<string, unknown>) => admin.from('signature_templates').insert(r).select('id').single()
  let { data, error } = await insert(order === undefined ? row : { ...row, signing_order: order })
  if (error && order !== undefined) {
    if (order === 'serial') return fail(503, '"Sign in order" cannot be saved on a form yet. Nothing was saved; turn it off to save the form.')
    ;({ data, error } = await insert(row))
  }
  if (error || !data) return fail(500, 'Could not save the form')
  return { ok: true, id: (data as { id: string }).id, name }
}
