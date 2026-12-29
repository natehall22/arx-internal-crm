'use client'

import PhotoQueueNotice from '@/components/job/PhotoQueueNotice'
import { useJobPhotoQueue } from '@/components/job/useJobPhotoQueue'

const none = () => {}

/**
 * The job's waiting photos, run for as long as the job page is open: the cards that take photos only mount with their tab,
 * and a photo saved with no signal must not wait for that tab to be opened. `show` = say how many are waiting (Overview).
 */
export default function JobPagePhotoQueue({ jobId, show }: { jobId: string; show: boolean }) {
  const queue = useJobPhotoQueue(jobId, none)
  return show ? <PhotoQueueNotice queue={queue} /> : null
}
