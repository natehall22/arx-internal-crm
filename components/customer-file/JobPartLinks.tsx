'use client'

import { useRouter } from 'next/navigation'
import { useEffect } from 'react'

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
