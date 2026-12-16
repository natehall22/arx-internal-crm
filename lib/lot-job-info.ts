/** What the job page needs to know about a builder's lot job (server only): its agreement, PO, and where it stands (Not started → Scheduled → In progress → Done → Invoiced → Paid). */
import type { SupabaseClient } from '@supabase/supabase-js'

import { AGREEMENT_NEEDED, developmentAgreementHref, type AgreementStatus } from '@/lib/development-agreements'
import { agreementStatusFor } from '@/lib/development-agreements-db'
import { maySendForms } from '@/lib/signing/access'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { lotLineOf, lotStage, lotStepIndex, NO_FACTS, type LotStage } from '@/lib/lot-stage'
import { loadLotFacts } from '@/lib/lot-stage-db'
import { ymdInZone } from '@/lib/service-plans'
import { loadLotContext } from '@/lib/lot-jobs'

export type LotJobInfo = {
  community: string
  customerId: string | null
  agreement: AgreementStatus
  /** Where to send the development agreement from (null when the person may not). */
  sendHref: string | null
  po: string | null
  /** The builder requires a PO to invoice (customers.lot_po_required; default off). The card asks for the PO only then. */
  poRequired: boolean
  /** THIS job's own stage (lotStage over just this job's facts). null = the read failed: the card still shows, without a stage. */
  stage: LotStage | null
  stageIndex: number | null
  /** One line about the whole lot, the board's answer ("Lot: In progress · 3 of 4 crews done"). null = not read. */
  lotLine: string | null
}

export type LotJobFacts = { status: string | null; scheduled_date: string | null; completed_at: string | null }

export async function loadLotJobInfo(admin: SupabaseClient, orgId: string, user: { id: string; role: string; custom_role_id?: string | null }, job: LotJobFacts & { id: string }): Promise<LotJobInfo | null> {
  const lot = await loadLotContext(admin, job.id, orgId)
  if (!lot) return null
  const agreement = lot.customerId ? await agreementStatusFor(admin, orgId, lot.customerId, lot.community).catch(() => AGREEMENT_NEEDED) : AGREEMENT_NEEDED
  let stage: LotStage | null = null
  let lotLine: string | null = null
  try {
    const facts = (await loadLotFacts(admin, orgId, [lot.propertyId], ymdInZone(new Date(), await loadOrgTimeZone(admin, orgId)))).get(lot.propertyId) ?? NO_FACTS
    // The stepper is THIS job's stage; the lot-wide answer (same function, every job and crew) is the line under it.
    stage = lotStage({ jobs: facts.jobs.filter((j) => j.id === job.id), crews: facts.crews.filter((c) => c.job_id === job.id), mowing: false })
    lotLine = lotLineOf(facts)
  } catch (e) {
    console.error('[lot-job] stage could not be read; showing the card without it', e)
  }
  const canSend = lot.customerId && agreement.state === 'needed' ? await maySendForms(admin, orgId, user).catch(() => false) : false
  return {
    community: lot.community,
    customerId: lot.customerId,
    agreement,
    sendHref: canSend && lot.customerId ? developmentAgreementHref(lot.customerId, lot.community) : null,
    po: lot.po,
    poRequired: lot.poRequired,
    stage,
    stageIndex: stage ? lotStepIndex(stage) : null,
    lotLine,
  }
}
