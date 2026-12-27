import FileTabLink from '@/components/customer-file/FileTabLink'

import { JobPartChip } from '@/components/customer-file/JobPartLinks'

import { TAB_LABELS, type FileTab } from '@/lib/customer-file/access'
import type { SectionTab } from '@/lib/customer-file/sections'

/**
 * Anchor chips for the one-page file: each opens its section (if closed) and jumps to it. Notes are not a chip: the desktop rail is always there and
 * the phone has the Notes button in the bottom bar.
 */
export default function FileTabs({ base, tabs, open, labels = TAB_LABELS, canBill = true }: { base: string; tabs: FileTab[]; open: SectionTab[]; labels?: Record<FileTab, string>; /** With a job, Money is a part of the job section: listed only for someone who has that part. */ canBill?: boolean }) {
  const inJob = tabs.includes('job')
  return (
    <nav aria-label="File sections" className="sticky top-0 z-10 rounded-card border border-surface-line bg-surface shadow-card">
      <div className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-1">
        {tabs.filter((t) => t !== 'notes' && !(inJob && t === 'money' && !canBill)).map((t) => {
          const chip = 'inline-flex min-h-tap flex-1 shrink-0 items-center justify-center border-b-4 border-transparent px-2 sm:flex-none sm:px-4 text-ui-sm font-semibold text-ink aria-[current=true]:border-accent aria-[current=true]:bg-accent-soft'
          if (inJob && (t === 'money' || t === 'files')) {
            return (
              <JobPartChip key={t} part={t} href={`${base}/job/${t}#job-section-${t}`} className={chip}>
                {labels[t]}
              </JobPartChip>
            )
          }
          const href = `${base}?open=${Array.from(new Set([...open, t])).join(',')}#sec-${t}`
          return (
            <FileTabLink key={t} tab={t as SectionTab} first={t === open[0]} href={href} className={chip}>
              {labels[t]}
            </FileTabLink>
          )
        })}
      </div>
    </nav>
  )
}
