import type { ReactNode } from 'react'

import WinScreen from '@/components/sisu/WinScreen'
import { SisuProfileProvider } from '@/components/sisu/words'
import { requireAuth } from '@/lib/auth'
import { clientOrgProfile, loadOrgProfile } from '@/lib/org-profile'
import { createServiceClient } from '@/lib/supabase/service'

/** Every Sisu page: the company's words, and a finished contest's winner (shown here, nowhere else in the CRM). */
export default async function SisuLayout({ children }: { children: ReactNode }) {
  const { profile } = await requireAuth()
  const orgProfile = await loadOrgProfile(createServiceClient(), profile.org_id)
  return (
    <SisuProfileProvider profile={clientOrgProfile(orgProfile)}>
      {children}
      <WinScreen />
    </SisuProfileProvider>
  )
}
