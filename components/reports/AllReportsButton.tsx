import Link from 'next/link'

import { Button } from '@/components/ui/button'

/** The Reports pages' one main action. On a narrow phone it says "All", so the title keeps its row. */
export function AllReportsButton() {
  return <Button asChild className="max-[399px]:px-3"><Link href="/reports/explore"><span>All<span className="max-[399px]:sr-only"> reports</span></span></Link></Button>
}
