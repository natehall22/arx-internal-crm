import { dealHiddenFrom, proposalHiddenFrom } from '@/lib/category-scope'
import { contractPriceMismatch, quotePriceBlock } from '@/lib/quote-pricing-db'
import { loadQuoteContext, priceForSelection } from '@/lib/quotes/load'
import { defaultSelectedIds } from '@/lib/quotes/pricing'
import { NextRequest, NextResponse } from 'next/server'
import { orgAppUrl } from '@/lib/company-links'
import { requireAuthApi } from '@/lib/auth'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { orgDb } from '@/lib/supabase/org-db'
import { createServiceClient } from '@/lib/supabase/service'
import { getOrgBrandResult, usesOriginalCompanyAssets } from '@/lib/org-brand'
import { builtInContractsAvailable, loadOrgProfileStrict } from '@/lib/org-profile'
import {
  saveDealSaleCredit,
  loadDealSaleCredit,
  diffSaleCredit,
  SALE_CREDIT_EDIT_ROLES,
  isSelfGenSetterClearOnly,
  type SaleCreditChange,
} from '@/lib/deal-sale-credit'
import { isSuperAdmin } from '@/lib/super-admin'
import { cleanContractScope, cleanRoofColor, CONTRACT_SCOPE_OF_WORK_MAX } from '@/lib/contracts/terms'
import { buildContractReadyEmail } from '@/lib/contracts/customer-emails'
import { getDocumentBrand } from '@/lib/org-brand'
import { newSigningTokenColumns } from '@/lib/signing-tokens'
import { isMissingColumnError } from '@/lib/missing-column'
import { getSigningProvider } from '@/lib/signing/provider'

const SCOPE_NOT_READY = "Scope of work can't be saved yet. Ask an admin, or clear the scope to send without it."

export async function POST(request: NextRequest) {
  let auth: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    auth = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const { authUser, profile } = auth
  try {

    if (await resolveSalesDocAccessBarred(createServiceClient(), authUser.id, profile)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const supabase = createServiceClient()
    // The built-in agreements are roofing-install contracts: another kind of company sends its own from Signatures.
    // Fail closed: if the company's profile or brand cannot be read we cannot tell whose contract this is, so refuse.
    const [orgProfile, orgBrand] = await Promise.all([loadOrgProfileStrict(supabase, profile.org_id), getOrgBrandResult(supabase, profile.org_id)])
    if (!orgProfile.ok || !orgBrand.ok) {
      return NextResponse.json({ error: 'Could not confirm your company settings. Try again in a moment.' }, { status: 503 })
    }
    if (!builtInContractsAvailable(orgProfile.profile, usesOriginalCompanyAssets(orgBrand.brand))) {
      return NextResponse.json({ error: 'Use Forms to send your own agreement' }, { status: 403 })
    }
    const body = await request.json()

    const {
      opportunityId,
      proposalId,
      agreementType,
      customerName,
      customerEmail,
      customerPhone,
      projectAddress,
      projectCost,
      totalSquares,
      roofColor,
      scopeRoofReplacement,
      scopeRoofRepair,
      scopeGutters,
      scopeSiding,
      scopeOther,
      scopeOfWork,
      paymentMethod,
      financeCompany,
      depositAmount,
      estCompletionDate,
      exclusions,
      additionalProducts,
      notes,
      repName,
      repTitle,
      repSignature,
      saleCredit,
    } = body

    const safeAgreementType =
      agreementType === 'contingency'
        ? 'contingency'
        : agreementType === 'repair'
          ? 'repair'
          : 'installation'
    // Insurance switched off for the company (Settings → Features): no contingency agreement, no insurance payment.
    if (safeAgreementType === 'contingency' || paymentMethod === 'insurance') {
      const featureOff = await orgFeatureOffResponse(profile.org_id, 'insurance')
      if (featureOff) return featureOff
    }
    const safeProjectCost = safeAgreementType === 'contingency' ? 0 : Number(projectCost || 0)
    const safeDepositAmount = safeAgreementType === 'contingency' ? 0 : Number(depositAmount || 0)
    const safePaymentMethod = safeAgreementType === 'contingency' ? 'insurance' : (paymentMethod || 'cash')
    const safeTotalSquares =
      safeAgreementType === 'contingency' || safeAgreementType === 'repair'
        ? null
        : (totalSquares || null)
    // The color the customer picked, typed by the rep; the customer initials a line confirming it. Installation only —
    // repair and contingency agreements have no color acknowledgement.
    const safeRoofColor = safeAgreementType === 'installation' ? cleanRoofColor(roofColor) : null
    const safeEstCompletionDate = safeAgreementType === 'contingency' ? null : (estCompletionDate || null)
    const safeExclusions = safeAgreementType === 'contingency' ? null : (exclusions || null)
    const safeAdditionalProducts =
      safeAgreementType === 'contingency' || safeAgreementType === 'repair'
        ? null
        : (additionalProducts || null)
    // The quote's scope of work as the rep left it (prefilled in Send Agreement, trimmable). Part of what the customer signs:
    // stored once here and never changed (DB trigger). A contingency agreement has no scope.
    const cleanedScope = safeAgreementType === 'contingency' ? null : cleanContractScope(scopeOfWork)
    if (cleanedScope === 'too_long') {
      return NextResponse.json(
        { error: `The scope of work is too long (over ${CONTRACT_SCOPE_OF_WORK_MAX.toLocaleString('en-US')} characters). Shorten it and try again.` },
        { status: 400 }
      )
    }
    const safeScopeOfWork = cleanedScope
    // Before anything is written (sale credit, voiding the pending agreement): if the column cannot be confirmed (migration
    // 202612070010 not applied, or any read error), an agreement with a scope is refused rather than sent without it.
    // A blank scope sends as before.
    if (safeScopeOfWork) {
      const { error: probeError } = await orgDb(supabase, profile.org_id).from('order_form_contracts').select('scope_of_work').limit(1)
      // Fails closed: any error (missing column or a passing hiccup) refuses before the sale credit save and the void below.
      if (probeError) {
        console.error('[contracts/create] could not confirm order_form_contracts.scope_of_work (migration 202612070010?):', probeError)
        return NextResponse.json({ error: SCOPE_NOT_READY }, { status: 503 })
      }
    }
    const agreementLabel =
      safeAgreementType === 'contingency'
        ? 'Insurance Contingency Agreement'
        : safeAgreementType === 'repair'
          ? 'Repair Agreement'
          : 'Installation Agreement'

    const needsProjectPrice = safeAgreementType === 'installation' || safeAgreementType === 'repair'
    if (!customerName || !projectAddress || (needsProjectPrice && !safeProjectCost)) {
      return NextResponse.json(
        {
          error: needsProjectPrice
            ? 'Customer name, project address, and project cost are required'
            : 'Customer name and project address are required',
        },
        { status: 400 }
      )
    }

    if (safeAgreementType === 'installation' && !safeRoofColor) {
      return NextResponse.json(
        { error: 'Enter the color the customer chose' },
        { status: 400 }
      )
    }

    if (!repName || !repSignature) {
      return NextResponse.json(
        { error: 'Representative name and signature are required' },
        { status: 400 }
      )
    }

    // The opportunity id comes from the request: confirm it is this org's before anything below
    // writes against it (sale credit, voiding pending contracts, the new contract row).
    if (opportunityId) {
      const { data: opportunity } = await supabase
        .from('opportunities')
        .select('id')
        .eq('id', opportunityId)
        .eq('org_id', profile.org_id)
        .maybeSingle()
      if (!opportunity || (await dealHiddenFrom(supabase, profile, opportunityId))) {
        return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
      }
    }
    if (proposalId) {
      const { data: proposal } = await supabase
        .from('proposals')
        .select('id')
        .eq('id', proposalId)
        .eq('org_id', profile.org_id)
        .maybeSingle()
      if (!proposal || (await proposalHiddenFrom(supabase, profile, proposalId))) {
        return NextResponse.json({ error: 'Proposal not found' }, { status: 404 })
      }
      // Price lock: an agreement for a quote that is priced past the rep's limit cannot be sent until an owner approves it.
      const priceHold = await quotePriceBlock(supabase, profile.org_id, proposalId)
      if (priceHold) return NextResponse.json({ error: priceHold.error, code: priceHold.status === 503 ? 'price_check_unknown' : 'price_approval_needed' }, { status: priceHold.status })
    }

    // Price lock: a person who may not price freely cannot get round the quote's price with the agreement screen. The agreement must come
    // from a quote and carry that quote's own one-time total (a typed amount is refused).
    if (needsProjectPrice) {
      const mismatch = await contractPriceMismatch(supabase, profile.org_id, { ...profile, id: authUser.id }, { proposalId: typeof proposalId === 'string' && proposalId ? proposalId : null, projectCost: safeProjectCost }, async (id) => {
        const ctx = await loadQuoteContext(supabase, profile.org_id, id)
        if (!ctx) return null
        const totals = [priceForSelection(ctx, defaultSelectedIds(ctx.lines)).totalCents]
        const { data: pr } = await orgDb(supabase, profile.org_id).from('proposals').select('financed_contract_total').eq('id', id).maybeSingle()
        const fin = Number((pr as { financed_contract_total?: number | string | null } | null)?.financed_contract_total)
        if (Number.isFinite(fin) && fin > 0) totals.push(Math.round(fin * 100))
        return totals
      })
      if (mismatch) return NextResponse.json({ error: mismatch.error, code: mismatch.status === 503 ? 'price_check_unknown' : 'price_amount_mismatch' }, { status: mismatch.status })
    }

    // Sale credit (closer / setter / self-generated) is confirmed here, on the signing screen,
    // and saved with the deal before the agreement goes out. Once a sale agreement is signed
    // the same writer only lets an owner change it (lib/deal-sale-credit.ts).
    if (opportunityId && needsProjectPrice && saleCredit && typeof saleCredit === 'object') {
      const next: SaleCreditChange = {}
      if ('closerUserId' in saleCredit) next.closerUserId = saleCredit.closerUserId || null
      if ('setterUserId' in saleCredit) next.setterUserId = saleCredit.setterUserId || null
      if (typeof saleCredit.isSelfGenerated === 'boolean') next.isSelfGenerated = saleCredit.isSelfGenerated
      if (!next.closerUserId) {
        return NextResponse.json({ error: 'Pick who closed this sale.' }, { status: 400 })
      }
      // Anyone who can send a contract may CONFIRM the stored credit; only owners (or a super
      // admin) may change it — otherwise a rep could credit themselves before signing.
      if (!SALE_CREDIT_EDIT_ROLES.has(String(profile.role || '').toLowerCase()) && !isSuperAdmin(profile)) {
        const stored = await loadDealSaleCredit(supabase, profile.org_id, opportunityId)
        const changes = stored ? diffSaleCredit(stored.credit, next) : next
        if (Object.keys(changes).length > 0 && !(stored && isSelfGenSetterClearOnly(stored.credit, changes))) {
          return NextResponse.json(
            { error: 'Only an owner or admin can change who gets credit for this sale.' },
            { status: 403 }
          )
        }
      }
      const savedCredit = await saveDealSaleCredit(supabase, {
        orgId: profile.org_id,
        opportunityId,
        actor: profile,
        next,
        reason: typeof saleCredit.reason === 'string' ? saleCredit.reason : null,
      })
      if (!savedCredit.ok) {
        return NextResponse.json({ error: savedCredit.error }, { status: savedCredit.status })
      }
    }

    // Supersede any unsigned contract still out with the customer. Voided, not deleted:
    // it keeps a record of what was sent, and its signing link stops working because
    // /contracts/sign rejects voided contracts.
    if (opportunityId) {
      const { error: voidError } = await supabase
        .from('order_form_contracts')
        .update({ status: 'voided', updated_at: new Date().toISOString() })
        .eq('opportunity_id', opportunityId)
        .eq('agreement_type', safeAgreementType)
        .eq('status', 'pending_customer')

      if (voidError) {
        console.error('Error voiding existing pending contracts:', voidError)
      }
    }

    const clientIp = request.headers.get('x-forwarded-for')?.split(',')[0] || 
                     request.headers.get('x-real-ip') || 
                     'unknown'

    // Checked before the row is written: a contract with no working signing link must not be created.
    const appUrl = await orgAppUrl(profile.org_id)

    // The link's token is shown once, here; the row keeps only its hash (and an encrypted copy for "Copy link").
    const { token: signingToken, columns: signingTokenColumns } = newSigningTokenColumns('contract')

    const contractRow: Record<string, unknown> = {
        ...signingTokenColumns,
        org_id: profile.org_id,
        agreement_type: safeAgreementType,
        opportunity_id: opportunityId || null,
        proposal_id: proposalId || null,
        customer_name: customerName,
        customer_email: customerEmail || null,
        customer_phone: customerPhone || null,
        project_address: projectAddress,
        project_cost: safeProjectCost,
        total_squares: safeTotalSquares,
        scope_roof_replacement: scopeRoofReplacement || false,
        scope_roof_repair: scopeRoofRepair || false,
        scope_gutters: scopeGutters || false,
        scope_siding: scopeSiding || false,
        scope_other: scopeOther || null,
        payment_method: safePaymentMethod,
        // Only a finance deal has a lender. The modal pre-fills the proposal's lender and keeps it
        // when the rep switches to insurance/cash, which printed "Insurance (Sunlight Financial)".
        finance_company:
          (safeAgreementType === 'installation' || safeAgreementType === 'repair') && safePaymentMethod === 'finance'
            ? (financeCompany || null)
            : null,
        deposit_amount: safeDepositAmount,
        est_completion_date: safeEstCompletionDate,
        exclusions: safeExclusions,
        additional_products: safeAdditionalProducts,
        notes: notes || null,
        rep_name: repName,
        rep_title: repTitle || 'Sales Representative',
        rep_signature_data: repSignature,
        rep_signed_at: new Date().toISOString(),
        rep_ip: clientIp,
        status: 'pending_customer',
        created_by: profile.id,
        // Only an installation agreement carries a color, and only then is the key sent: a deploy that lands before
        // migration 202611230060 must not break every other contract.
        ...(safeRoofColor ? { roof_color: safeRoofColor } : {}),
        // Same rule for the scope: the key is sent only when there is one (migration 202612070010).
        ...(safeScopeOfWork ? { scope_of_work: safeScopeOfWork } : {}),
    }
    const insertContract = (row: Record<string, unknown>) =>
      supabase.from('order_form_contracts').insert(row).select('*').single()
    let { data: contract, error: insertError } = await insertContract(contractRow)
    if (insertError && isMissingColumnError(insertError, 'roof_color')) {
      console.warn('[contracts/create] order_form_contracts.roof_color is missing (migration 202611230060 not applied); retrying without it')
      const { roof_color: _skipped, ...withoutColor } = contractRow
      ;({ data: contract, error: insertError } = await insertContract(withoutColor))
    }
    // The scope is part of what the customer signs: never send the agreement without it. (Blank sends no key, so a
    // missing column only matters when there is a scope; the check above normally refuses before anything is written.)
    if (insertError && isMissingColumnError(insertError, 'scope_of_work')) {
      console.error('[contracts/create] order_form_contracts.scope_of_work is missing (migration 202612070010 not applied)')
      return NextResponse.json({ error: SCOPE_NOT_READY }, { status: 503 })
    }

    if (insertError || !contract) {
      console.error('Error creating contract:', insertError)
      return NextResponse.json(
        { error: 'Failed to create contract' },
        { status: 500 }
      )
    }

    const signingUrl = `${appUrl}/contracts/sign/${signingToken}`

    // Sent through the signing engine (lib/signing/provider.ts): an envelope + a 'sent' event, and the same email as always.
    // A contract is always carried natively. Nothing here may break the contract that was just created.
    try {
      const email = customerEmail
        ? buildContractReadyEmail({
            brand: await getDocumentBrand(supabase, profile.org_id),
            agreementLabel,
            customerName,
            signingUrl,
            projectAddress,
            isContingency: safeAgreementType === 'contingency',
            projectCost: safeProjectCost,
            repName,
          })
        : null
      const provider = await getSigningProvider(supabase, profile.org_id, 'contract')
      await provider.send(supabase, {
        kind: 'contract',
        row: contract as Record<string, any>,
        actor: { userId: profile.id, name: repName },
        deliver: email ? { to: customerEmail, subject: email.subject, text: email.text, html: email.html } : null,
      })
    } catch (sendError) {
      console.error('Error sending contract:', sendError)
    }

    if (opportunityId) {
      await supabase.from('activities').insert({
        org_id: profile.org_id,
        opportunity_id: opportunityId,
        user_id: profile.id,
        type: 'note',
        body: `${agreementLabel} created and sent to ${customerEmail || 'customer'}. Signing link: ${signingUrl}`,
      })
    }

    return NextResponse.json({
      success: true,
      contractId: contract.id,
      signingToken,
      signingUrl,
    })
  } catch (error) {
    console.error('Contract create error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to create contract' },
      { status: 500 }
    )
  }
}
