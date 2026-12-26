'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect } from 'react'

/** Money and Files are parts of the job section. The job page listens for this and opens the part. */
export const OPEN_JOB_PART = 'file:open-job-part'

/** The Money / Files chip. With the job section on screen it opens the part there (again, if it was closed); else it follows the link. */
export function JobPartChip({ href, part, className, children }: { href: string; part: 'money' | 'files'; className: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || !document.getElementById(`job-section-${part}`)) return
        e.preventDefault()
        window.dispatchEvent(new CustomEvent(OPEN_JOB_PART, { detail: part }))
      }}
    >
      {children}
    </Link>
  )
}

/** #sec-money and #sec-files name no section of their own on a file with a job: open the job's part instead. */
export function FoldedHash({ base }: { base: string }) {
  const router = useRouter()
  useEffect(() => {
    const go = () => {
      const part = /^#sec-(money|files)$/.exec(window.location.hash)?.[1]
      if (part) router.replace(`${base}/job/${part}#job-section-${part}`)
    }
    go()
    window.addEventListener('hashchange', go)
    return () => window.removeEventListener('hashchange', go)
  }, [base, router])
  return null
}
