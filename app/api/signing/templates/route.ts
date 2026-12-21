import { NextRequest, NextResponse } from 'next/server'

import { canManageTemplates, canSendDocuments, mayManageSavedForms } from '@/lib/signing/access'
import { loadOrgProfile } from '@/lib/org-profile'
import { loadHasSaleFlow } from '@/lib/signing/sale-flow'
import { getDocumentBrand } from '@/lib/org-brand'
import { createSavedForm, savedFormRefusal, type SavedFormInput } from '@/lib/signing/saved-forms'
import { filledStarter, findStarter, missingBrand, missingBrandMessage, starterSummaries } from '@/lib/signing/starter-forms'
import { PRIVATE, staffSigningGate } from '@/lib/signing/staff-gate'

export const dynamic = 'force-dynamic'
export const maxDuration = 60
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: PRIVATE })

/** GET /api/signing/templates — the company's saved layouts (anyone who can send documents sees them to send from them). */
export async function GET() {
  const g = await staffSigningGate(null)
  if ('error' in g) return g.error
  const me = { id: g.userId, role: g.profile.role, custom_role_id: g.profile.custom_role_id }
  if (!(await canSendDocuments(g.admin, me))) return json({ error: 'Forbidden' }, 403)
  const { data, error } = await g.admin.from('signature_templates').select('id, name, page_count, roles, created_at, updated_at').eq('org_id', g.profile.org_id).is('archived_at', null).order('name', { ascending: true })
  if (error) return json({ ready: false, templates: [] })
  const canManage = await canManageTemplates(g.admin, me)
  // Starter forms are offered to the people who may create saved forms (the list only; the wording opens in the editor).
  return json({ ready: true, canManage, saleFlow: await loadHasSaleFlow(g.admin, g.profile.org_id), templates: data ?? [], starters: canManage && (await mayManageSavedForms(g.admin, me)) ? starterSummaries() : [] })
}

/**
 * POST /api/signing/templates — managers and admins only, through the ONE writer `createSavedForm`. Either JSON { name, roles, fields,
 * uploadPath, signingOrder? } (the PDF was uploaded to a slot from /api/signing/uploads), or { starter, name, sections } (a starter form the owner
 * edited: its signers and layout come from the starter on the server, the wording and which blanks the sender fills
 * (`senderBlanks`) from the editor; the door-sale notice's wording is locked to the starter's).
 */
export async function POST(request: NextRequest) {
  const g = await staffSigningGate(request)
  if ('error' in g) return g.error
  const me = { id: g.userId, role: g.profile.role, custom_role_id: g.profile.custom_role_id }
  const orgId = g.profile.org_id as string
  // Permission before reading the body (createSavedForm checks again: it is the writer's own guard).
  const refused = await savedFormRefusal(g.admin, orgId, me)
  if (refused) return json({ error: refused.error }, refused.status)
  let payload: Record<string, any>
  try { payload = await request.json() } catch { return json({ error: 'Bad request' }, 400) }
  let input: SavedFormInput
  if (payload.starter !== undefined) {
    const starter = findStarter(payload.starter, (await loadOrgProfile(g.admin, orgId)).id)
    if (!starter) return json({ error: 'That starter form is not available' }, 400)
    const d = await getDocumentBrand(g.admin, orgId)
    const brand = { name: d.legalName || d.name, addressLine: d.addressLine, phone: d.phone }
    const missing = missingBrand(starter, brand)
    if (missing.length) return json({ error: missingBrandMessage(missing) }, 400)
    // The notice's legal wording is locked: its sections always come from the starter, never the browser.
    const sections = starter.notice ? filledStarter(starter, brand).sections : payload.sections
    input = { kind: 'text', doc: { title: payload.name, sections, signers: starter.signers, notice: starter.notice === true, senderBlanks: payload.senderBlanks } }
  } else {
    input = { kind: 'upload', name: payload.name, roles: payload.roles, fields: payload.fields, uploadPath: payload.uploadPath, signingOrder: payload.signingOrder }
  }
  const made = await createSavedForm(g.admin, { orgId, me }, input)
  if (!made.ok) return json({ error: made.error }, made.status)
  return json({ id: made.id }, 201)
}
