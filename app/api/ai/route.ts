import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { runAi, type AiCaller } from '@/lib/ai/door'
import { isUuid, loadJobPacketInput, loadNotesSummaryInput } from '@/lib/ai/job-context'
import { jobPacketTask, notesSummaryTask } from '@/lib/ai/tasks'
import { createServiceClient } from '@/lib/supabase/service'

/** Above the slowest task timeout here (45 s), so the door can always settle and audit. */
export const maxDuration = 60

/**
 * The job page's two AI helpers, through the AI door (lib/ai/door.ts). The browser sends only the job id: the server
 * loads the job's notes / sold scope itself and checks the person may read them. Response: `{ result: <JSON string>, aiRunId }`
 * (`aiRunId` = the run's audit row, for the draft's thumbs: components/ai/AiDraftFeedback.tsx). (The four other actions this route used to take had no caller and were deleted 2026-12-02.)
 */
export type AIAction = 'notes_summary' | 'job_packet_summary'

export async function POST(request: Request) {
  let caller: AiCaller & { profile: Awaited<ReturnType<typeof requireAuthApi>>['profile'] }
  try {
    const { authUser, profile } = await requireAuthApi()
    caller = { userId: authUser.id, profile }
  } catch (error) {
    if (error instanceof Error && error.message === 'Account disabled') return NextResponse.json({ error: 'Account disabled' }, { status: 403 })
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const body = (await request.json().catch(() => null)) as { action?: unknown; jobId?: unknown } | null
    const action = body?.action
    if (action !== 'notes_summary' && action !== 'job_packet_summary') return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
    const jobId = body?.jobId
    if (!isUuid(jobId)) return NextResponse.json({ error: 'jobId is required' }, { status: 400 })

    const admin = createServiceClient()
    const run =
      action === 'notes_summary'
        ? await runAi(notesSummaryTask, caller, () => loadNotesSummaryInput(admin, caller.profile, jobId))
        : await runAi(jobPacketTask, caller, () => loadJobPacketInput(admin, caller.profile, jobId))
    if (!run.ok) return NextResponse.json({ error: run.message, code: run.code }, { status: run.status })
    return NextResponse.json({ result: JSON.stringify(run.output), aiRunId: run.aiRunId })
  } catch (error) {
    console.error('AI route error:', error)
    return NextResponse.json({ error: 'Failed to process AI request' }, { status: 500 })
  }
}
