'use client'

import { useEffect, useState } from 'react'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import PayrollStatementView from '@/components/payroll/PayrollStatementView'
import { Select } from '@/components/ui/field'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { formatDate } from '@/lib/format'
import type { PayrollStatementPayload } from '@/lib/payroll-statement'

type PeriodOption = {
  id: string
  period_label: string
  scheduled_pay_date: string
  status: string
}

export default function CommissionStatementPage() {
  const params = useParams()
  const searchParams = useSearchParams()
  const router = useRouter()
  const periodId = params.periodId as string
  const userIdParam = searchParams.get('user_id')

  const [periods, setPeriods] = useState<PeriodOption[]>([])
  const [statement, setStatement] = useState<PayrollStatementPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    fetch('/api/commissions/periods')
      .then((r) => (r.ok ? r.json() : { periods: [] }))
      .then((j) => setPeriods(j.periods || []))
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (!periodId) return
    setLoading(true)
    setError(null)
    const q = userIdParam ? `&user_id=${encodeURIComponent(userIdParam)}` : ''
    fetch(`/api/commissions/statement?period_id=${encodeURIComponent(periodId)}${q}`)
      .then(async (res) => {
        if (res.status === 401) {
          router.push('/login')
          return null
        }
        if (!res.ok) {
          const j = await res.json().catch(() => ({}))
          throw new Error((j as { error?: string }).error || 'Failed to load statement')
        }
        return res.json()
      })
      .then((data) => {
        if (data) setStatement(data as PayrollStatementPayload)
      })
      .catch((e) => {
        setStatement(null)
        setError(e instanceof Error ? e.message : 'Failed to load')
      })
      .finally(() => setLoading(false))
  }, [periodId, userIdParam, router])

  const changePeriod = (id: string) => {
    const base = `/commissions/statement/${id}`
    router.push(userIdParam ? `${base}?user_id=${encodeURIComponent(userIdParam)}` : base)
  }

  return (
    <PageShell width="detail">
      <PageHeader
        title="Pay statement"
        subtitle="Read-only commission and hourly breakdown for the selected pay period."
        back={{ href: '/dashboard', label: 'Dashboard' }}
        meta={userIdParam ? <Link href="/commissions/team" className="inline-flex min-h-tap items-center font-semibold text-brand-700 underline underline-offset-2">Team pay</Link> : undefined}
        actions={periods.length > 0 ? (
          <label className="flex w-full flex-col gap-1 text-ui-sm font-semibold text-ink sm:w-auto">
            Pay period
            <Select className="sm:min-w-[18rem]" value={periodId} onChange={(e) => changePeriod(e.target.value)}>
              {periods.map((p) => (
                <option key={p.id} value={p.id}>
                  Pay {formatDate(p.scheduled_pay_date)} · {p.status}
                </option>
              ))}
            </Select>
          </label>
        ) : undefined}
        className="pb-0"
      />
      <PayrollStatementView statement={statement} loading={loading} error={error} />
    </PageShell>
  )
}
