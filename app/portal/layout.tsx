import type { ReactNode } from 'react'

import PlainLookScope from '@/components/look/PlainLookScope'

export default function Layout({ children }: { children: ReactNode }) {
  return <PlainLookScope>{children}</PlainLookScope>
}
