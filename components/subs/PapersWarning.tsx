import { alertClass } from '@/lib/color-code'
import { cn } from '@/lib/cn'

/** The line under a crew picker when that crew's papers run out before the work is done (lib/trade-papers.ts `papersNote`). It warns; it never blocks. */
export default function PapersWarning({ note, className }: { note: string | null; className?: string }) {
  return note ? <p role="status" className={cn('flex items-start gap-2 rounded-ui border px-3 py-2 text-ui-base font-semibold', alertClass('warning').pill, className)}>{note}.</p> : null
}
