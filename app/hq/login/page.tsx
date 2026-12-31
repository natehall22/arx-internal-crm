import { headers } from 'next/headers'
import { notFound } from 'next/navigation'

import SignIn from '@/components/hq/SignIn'
import { isHqHost } from '@/lib/hq/host'

export const dynamic = 'force-dynamic'

export default function HqLoginPage({ searchParams }: { searchParams?: { problem?: string } }) {
  if (!isHqHost(headers().get('host'))) notFound()
  return <SignIn problem={typeof searchParams?.problem === 'string' ? searchParams.problem : undefined} />
}
