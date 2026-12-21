import type { ReactNode } from 'react'

import PlainLookScope from '@/components/look/PlainLookScope'

/** The ONE layout for customer-facing (and new-hire signing) routes: always Plain, never the company look. Each such route's layout.tsx re-exports this. */
export default function PlainLookLayout({ children }: { children: ReactNode }) {
  return <PlainLookScope>{children}</PlainLookScope>
}
