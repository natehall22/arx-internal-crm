import type { ReactNode } from 'react'

/** Customer-facing pages never take the staff company look (lib/company-look.ts): this scope is Plain even when <html> is themed. */
export default function CustomerLayout({ children }: { children: ReactNode }) {
  return <div data-look="plain" className="contents">{children}</div>
}
