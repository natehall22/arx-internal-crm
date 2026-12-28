'use client'

import * as React from 'react'
import Link from 'next/link'

import { askJobAction, type JobAction } from '@/lib/customer-file/quick-events'

/** The header's next-step link when the job section can do it: opens the section (the link) and asks it to do the thing. */
const JobActionLink = React.forwardRef<HTMLAnchorElement, React.ComponentProps<typeof Link> & { jobId: string; action: JobAction }>(function JobActionLink({ jobId, action, onClick, ...props }, ref) {
  return <Link ref={ref} {...props} onClick={(e) => {
    onClick?.(e)
    // Ctrl / Cmd / Shift click opens the page elsewhere: nothing is done here.
    if (!(e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)) askJobAction(jobId, action)
  }} />
})
export default JobActionLink
