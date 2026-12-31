import type { ReactNode } from 'react'

import WinScreen from '@/components/sisu/WinScreen'

/** Every Sisu page: a finished contest's winner is shown here, and nowhere else in the CRM. */
export default function SisuLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <WinScreen />
    </>
  )
}
