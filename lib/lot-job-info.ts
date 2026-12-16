/** What the job page needs to know about a builder's lot job (server only): its agreement, PO, and where it stands (Not started → Scheduled → In progress → Done → Invoiced → Paid). */
import type { SupabaseClient } from '@supabase/supabase-js'

import { AGREEMENT_NEEDED, developmentAgreementHref, type AgreementStatus } from '@/lib/development-agreements'
import { agreementStatusFor } from '@/lib/development-agreements-db'
import { maySendForms } from '@/lib/signing/access'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { lotStage, lotStepIndex, NO_FACTS, type LotStage } from '@/lib/lot-stage'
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
  /** Where the whole lot stands (every job and crew on it): the same answer the Development board shows. */
  stage: LotStage
  stageIndex: number
}

export type LotJobFacts = { status: string | null; scheduled_date: string | null; completed_at: string | null }

export async function loadLotJobInfo(admin: SupabaseClient, orgId: string, user: { id: string; role: string; custom_role_id?: string | null }, job: LotJobFacts & { id: string }): Promise<LotJobInfo | null> {
  const lot = await loadLotContext(admin, job.id, orgId)
  if (!lot) return null
  const agreement = lot.customerId ? await agreementStatusFor(admin, orgId, lot.customerId, lot.community).catch(() => AGREEMENT_NEEDED) : AGREEMENT_NEEDED
  const facts = (await loadLotFacts(admin, orgId, [lot.propertyId], ymdInZone(new Date(), await loadOrgTimeZone(admin, orgId)))).get(lot.propertyId) ?? NO_FACTS
  const stage = lotStage(facts)
  const canSend = lot.customerId && agreement.state === 'needed' ? await maySendForms(admin, orgId, user).catch(() => false) : false
  return {
    community: lot.community,
    customerId: lot.customerId,
    agreement,
    sendHref: canSend && lot.customerId ? developmentAgreementHref(lot.customerId, lot.community) : null,
    po: lot.po,
    stage,
    stageIndex: lotStepIndex(stage),
  }
}
