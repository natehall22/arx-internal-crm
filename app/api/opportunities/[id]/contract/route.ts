import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { dealHiddenFrom } from '@/lib/category-scope'
import { readContractUpload, type ContractFile } from '@/lib/contracts/contract-file'
import { correctUploadedContract, recordUploadedContract, type UploadedContractResult } from '@/lib/contracts/uploaded-contract'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { resolveOpsAccess } from '@/lib/ops-access'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

type Body = { upload_path?: unknown; file_name?: unknown; price?: unknown; sales_tax?: unknown; signed_on?: unknown; sale_credit?: unknown; file_only?: unknown; reason?: unknown }

/** Signed in, may handle sales documents, and the deal is theirs to open (closers: their own only; the shared gate). */
async function gate(request: NextRequest, opportunityId: string) {
  if (crossSiteWrite(request)) return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  let auth: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    auth = await requireAuthApi()
  } catch {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  }
  const admin = createServiceClient()
  if (await dealHiddenFrom(admin, auth.profile, opportunityId)) return { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  if (await resolveSalesDocAccessBarred(admin, auth.authUser.id, auth.profile)) return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  const body = ((await request.json().catch(() => null)) ?? {}) as Body
  let file: ContractFile | null = null
  if (body.upload_path) {
    const read = await readContractUpload(admin, auth.profile.org_id, opportunityId, body.upload_path, body.file_name)
    if (!read.ok) return { error: NextResponse.json({ error: read.error, code: 'file_refused' }, { status: read.status }) }
    file = read.file
  }
  return { admin, profile: auth.profile, body, file }
}

function answer(result: UploadedContractResult, message: string) {
  if (!result.ok) return NextResponse.json({ error: result.error, code: result.code, kept: result.kept, suggestedTax: result.suggestedTax }, { status: result.status })
  return NextResponse.json({ success: true, projectId: result.projectId, jobId: result.jobId, jobNumber: result.jobNumber, filed: result.filed, countsFrom: result.countsFrom, message })
}

function failed(error: unknown) {
  console.error('Contract upload API error:', error)
  return NextResponse.json({ error: 'The contract could not be saved. Please try again.' }, { status: 500 })
}

/**
 * POST - the deal's signed contract: it counts like one signed here (lib/contracts/uploaded-contract.ts makes the sale and the job).
 * The file was sent straight to storage first (./upload). No file = the one waiting on the deal, or finish a sale whose job was not made.
 */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const g = await gate(request, params.id)
    if (g.error) return g.error
    const { body } = g
    const result = await recordUploadedContract(g.admin, g.profile.org_id, g.profile, {
      opportunityId: params.id, file: g.file, price: body.price, salesTax: body.sales_tax, signedOn: body.signed_on, saleCredit: body.sale_credit, fileOnly: body.file_only === true,
    })
    const r = result.ok ? result : null
    return answer(result, r?.already ? 'This contract is already saved. Opening its job.' : r?.filed ? 'File saved. No new sale was made.' : 'Contract uploaded. Job created.')
  } catch (error) {
    return failed(error)
  }
}

/** PATCH - admins and owners put right a wrong price or file, until money or payroll has moved on the job. */
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const g = await gate(request, params.id)
    if (g.error) return g.error
    if (!(await resolveOpsAccess(g.admin, g.profile.id, g.profile)).canCancelJob) return NextResponse.json({ error: 'Only an admin or owner can correct a signed contract.' }, { status: 403 })
    const { body } = g
    return answer(await correctUploadedContract(g.admin, g.profile.org_id, g.profile, { opportunityId: params.id, file: g.file, price: body.price, salesTax: body.sales_tax, reason: body.reason }), 'Contract corrected.')
  } catch (error) {
    return failed(error)
  }
}
