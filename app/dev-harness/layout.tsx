import { notFound } from 'next/navigation'
import { devHarnessAllowed } from '@/lib/dev-harness'

// The gate for every /dev-harness route, decided per request on the server (never prerendered): a production build serves the harness only
// when the process was started with ENABLE_DEV_HARNESS=1 against the harness's fake Supabase address. See lib/dev-harness.ts.
export const dynamic = 'force-dynamic'

export default function DevHarnessLayout({ children }: { children: React.ReactNode }) {
  if (!devHarnessAllowed({
    nodeEnv: process.env.NODE_ENV,
    flag: process.env.ENABLE_DEV_HARNESS,
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
  })) notFound()
  return <>{children}</>
}
