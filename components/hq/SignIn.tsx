'use client'

import ProductLogo from '@/components/ProductLogo'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, Input } from '@/components/ui/field'

const PROBLEM: Record<string, string> = {
  wrong: 'That email and password did not work.',
  refused: 'This account can’t open HQ.',
  wait: 'Too many tries. Wait a few minutes and try again.',
  unavailable: 'Sign-in is not available right now. Try again in a minute.',
}

export function SignInFrame({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-surface-subtle text-ink">
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 px-4 py-8">
        <p className="flex items-center justify-center gap-2 text-ui-section font-semibold"><ProductLogo surface="page" className="h-8" /> HQ</p>
        <Card data-tint="none">
          <CardHeader><CardTitle>{title}</CardTitle></CardHeader>
          <CardContent>{children}</CardContent>
        </Card>
      </main>
    </div>
  )
}

export default function SignIn({ problem }: { problem?: string }) {
  const said = problem && Object.prototype.hasOwnProperty.call(PROBLEM, problem) ? PROBLEM[problem] : null
  return (
    <SignInFrame title="Sign in">
      <form method="POST" action="/api/hq/login" className="flex flex-col gap-4">
        {said ? <p role="alert" className="text-ui-base font-semibold text-danger">{said}</p> : null}
        <Field label="Email">{(p) => <Input {...p} name="email" type="email" autoComplete="username" autoCapitalize="none" required />}</Field>
        <Field label="Password">{(p) => <Input {...p} name="password" type="password" autoComplete="current-password" required />}</Field>
        <Button type="submit" size="lg">Sign in</Button>
      </form>
    </SignInFrame>
  )
}
