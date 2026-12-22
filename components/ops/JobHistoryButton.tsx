'use client'

import * as React from 'react'

import JobHistoryList from '@/components/ops/JobHistoryList'
import { Button, Dialog, DialogContent, DialogFooter } from '@/components/ui'

/**
 * "History" on the job page: who changed what, and when (newest first). A modal on desktop, a bottom sheet on a phone
 * (the shared Dialog). Read-only; the list comes from GET /api/ops/jobs/[id]/history.
 */
export default function JobHistoryButton({ jobId, className }: { jobId: string; className?: string }) {
  const [open, setOpen] = React.useState(false)
  return (
    <>
      <Button type="button" variant="secondary" size="sm" className={className ?? 'min-h-[44px]'} onClick={() => setOpen(true)}>
        History
      </Button>
      {open ? (
        <Dialog open onOpenChange={(o) => !o && setOpen(false)}>
          <DialogContent title="Job history">
            <JobHistoryList jobId={jobId} />
            <DialogFooter>
              <Button variant="secondary" className="min-h-[44px]" onClick={() => setOpen(false)}>
                Close
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  )
}
