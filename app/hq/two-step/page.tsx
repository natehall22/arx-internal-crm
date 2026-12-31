import { notFound, redirect } from 'next/navigation'

import { SignInFrame } from '@/components/hq/SignIn'
import TwoStep from '@/components/hq/TwoStep'
import { resolveHq } from '@/lib/hq/access'

export const dynamic = 'force-dynamic'

export default async function HqTwoStepPage() {
  const r = await resolveHq()
  if (r.status === 'off') notFound()
  if (r.status === 'ok') redirect('/hq')
  if (r.status !== 'two_step') redirect(r.status === 'signed_out' ? '/hq/login' : `/hq/login?problem=${r.status}`)
  return (
    <SignInFrame title={r.need === 'enroll' ? 'Set up your code' : 'Enter your code'}>
      <TwoStep need={r.need} />
    </SignInFrame>
  )
}
