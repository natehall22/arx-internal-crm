import Link from 'next/link'
import { ChevronRight } from 'lucide-react'

import { PageHeader } from '@/components/ui/page-header'

/** My day for someone who leads several crews: pick one. */
export default function CrewPicker({ crews }: { crews: Array<{ id: string; name: string }> }) {
  return (
    <>
      <PageHeader title="My day" subtitle="Which crew?" />
      <ul className="mt-4 flex flex-col gap-3">
        {crews.map((c) => (
          <li key={c.id}>
            <Link href={`/my-day?crew=${encodeURIComponent(c.id)}`} className="flex min-h-[64px] items-center justify-between gap-3 rounded-card border border-surface-line bg-surface px-4 text-lg font-semibold text-ink shadow-sm">
              {c.name}
              <ChevronRight aria-hidden className="h-6 w-6 shrink-0" />
            </Link>
          </li>
        ))}
      </ul>
    </>
  )
}
