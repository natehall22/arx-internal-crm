export const dynamic = 'force-dynamic'

import type { ReactNode } from 'react'

import { MotionMemoryProvider } from '@/components/ui/count-to'
import { requireAuth } from '@/lib/auth'
import { motionStartFor } from '@/lib/count-motion-server'

/** The page is a client page: this layout gives its number tiles the counts this person last saw (components/ui/count-to.tsx). */
export default async function Layout({ children }: { children: ReactNode }) {
  const { profile } = await requireAuth()
  return <MotionMemoryProvider userId={profile.id} initial={motionStartFor(profile.id)}>{children}</MotionMemoryProvider>
}
