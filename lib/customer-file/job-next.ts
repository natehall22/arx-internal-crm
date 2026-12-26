import type { SupabaseClient } from '@supabase/supabase-js'

import { jobCatchUpDeps } from '@/lib/job-catch-up-db'
import { deriveMaterialsState } from '@/lib/job-materials-state'
import { jobNextStep, type NextStepInput } from '@/lib/job-tabs'
import { DEFAULT_TIMEZONE, todayYmd } from '@/lib/timezone'
import type { FileTab } from '@/lib/customer-file/access'

type Next = { label: string; tab: FileTab } | null
type Job = { id: string; status: string; scheduled_date: string | null; materials_status: string | null; materials_step?: boolean }

/**
 * The file header's next step when the deal has a job: the SAME rule the job section uses (lib/job-tabs.ts jobNextStep), so the two
 * can never disagree. `stage` is the stepper's own next: kept for a finished job (collect payment) and for "Mark installed", which
 * only shows from the install day. Null = nothing to do yet. A failed read keeps the stepper's answer.
 */
export function pickJobNext(job: Job, stage: Next, input: NextStepInput): Next {
  if (job.status === 'complete' || job.status === 'collected' || job.status === 'cancelled') return stage
  if (job.status === 'on_hold') return { label: 'Resume the job', tab: 'job' }
  const n = jobNextStep(input)
  if (n.tab === 'materials') return { label: n.text, tab: 'job' }
  if (n.tab === 'crews' && job.status !== 'in_progress') return { label: n.text.startsWith('A crew') ? 'Update the crew date' : n.text, tab: 'job' }
  if (job.status === 'in_progress' || (!!job.scheduled_date && job.scheduled_date.slice(0, 10) <= input.todayYmd)) return stage
  return null
}

export async function jobFileNext(admin: SupabaseClient, orgId: string, job: Job, stage: Next): Promise<Next> {
  try {
    const [trades, materials] = await Promise.all([
      admin.from('work_orders').select('status, scheduled_date, install_days').eq('job_id', job.id).eq('org_id', orgId),
      jobCatchUpDeps.materialsState(admin, orgId, job.id, job.materials_status, { roofMaterials: true }).catch(() => deriveMaterialsState({ stored: job.materials_status })),
    ])
    if (trades.error) return stage
    return pickJobNext(job, stage, {
      jobStatus: job.status,
      materialsKey: materials.key,
      trades: (trades.data ?? []) as NextStepInput['trades'],
      todayYmd: todayYmd(DEFAULT_TIMEZONE),
      balanceOwedCents: null,
      materialsStep: job.materials_step !== false,
      allowed: ['crews', 'materials'],
    })
  } catch (e) {
    console.error('[customer-file] job next step failed', e)
    return stage
  }
}
