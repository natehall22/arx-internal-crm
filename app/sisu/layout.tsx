import type { ReactNode } from 'react'

import WinScreen from '@/components/sisu/WinScreen'
import { SisuProfileProvider } from '@/components/sisu/words'
import { requireAuth } from '@/lib/auth'
import { loadRequestSisuCss } from '@/lib/company-look-server'
import { clientOrgProfile, loadOrgProfile } from '@/lib/org-profile'
import { createServiceClient } from '@/lib/supabase/service'

/** Every Sisu page: the company's words, and a finished contest's winner (shown here, nowhere else in the CRM). */
export default async function SisuLayout({ children }: { children: ReactNode }) {
  const { profile } = await requireAuth()
  const [orgProfile, sisuCss] = await Promise.all([loadOrgProfile(createServiceClient(), profile.org_id), loadRequestSisuCss()])
  return (
    <SisuProfileProvider profile={clientOrgProfile(orgProfile)}>
      <style>{sisuCss}</style>
      {children}
      <WinScreen />
    </SisuProfileProvider>
  )
}
