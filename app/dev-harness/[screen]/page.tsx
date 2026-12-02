import { notFound } from 'next/navigation'
import { devHarnessAllowed } from '@/lib/dev-harness'
import HarnessScreens from './HarnessScreens'

// Decided per request on the server (never prerendered), so a production build only serves it when the process was started with
// ENABLE_DEV_HARNESS=1 against the harness's fake Supabase address. See lib/dev-harness.ts.
export const dynamic = 'force-dynamic'

export default function HarnessPage({ params }: { params: { screen: string } }) {
  if (!devHarnessAllowed({
    nodeEnv: process.env.NODE_ENV,
    flag: process.env.ENABLE_DEV_HARNESS,
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
  })) notFound()
  return <HarnessScreens params={params} />
}
