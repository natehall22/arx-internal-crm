'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'

import SettingsShell, { SettingsSection } from '@/components/admin/SettingsShell'
import { buttonVariants } from '@/components/ui/button'
import { Select } from '@/components/ui/field'
import { getRoleDisplayName } from '@/lib/permissions'
import { dateWords } from '@/lib/pdf/pay-band'
import type { UserRole } from '@/lib/types/database'

type Member = { id: string; full_name: string | null; role: string }
type Period = { id: string; period_label: string; scheduled_pay_date: string }

export default function TeamPayClient({ fromPayroll }: { fromPayroll: boolean }) {
  const router = useRouter()
  const [members, setMembers] = useState<Member[]>([])
  const [periods, setPeriods] = useState<Period[]>([])
  const [selectedPeriod, setSelectedPeriod] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    Promise.all([
      fetch('/api/commissions/team-members'),
      fetch('/api/commissions/periods'),
    ])
      .then(async ([teamRes, periodRes]) => {
        if (teamRes.status === 401 || periodRes.status === 401) {
          router.push('/login')
          return
        }
        if (teamRes.status === 403) {
          setError('Manager access required to view team pay statements.')
          return
        }
        const teamJson = teamRes.ok ? await teamRes.json() : { members: [] }
        const periodJson = periodRes.ok ? await periodRes.json() : { periods: [] }
        setMembers(teamJson.members || [])
        const ps = periodJson.periods || []
        setPeriods(ps)
        if (ps[0]?.id) setSelectedPeriod(ps[0].id)
      })
      .catch(() => setError('Failed to load team data'))
      .finally(() => setLoading(false))
  }, [router])

  return (
    <SettingsShell
      title="Team pay statements"
      subtitle="Read the pay statements of the people who report to you."
      back={fromPayroll ? { href: '/admin/payroll', label: 'Payroll' } : { href: '/dashboard', label: 'Dashboard' }}
    >
      <SettingsSection>
        {periods.length > 0 && (
          <label className="block text-ui-sm font-medium text-ink">
            Pay period
            <Select className="mt-1" value={selectedPeriod} onChange={(e) => setSelectedPeriod(e.target.value)}>
              {periods.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.period_label}, paid {dateWords(p.scheduled_pay_date.slice(0, 10))}
                </option>
              ))}
            </Select>
          </label>
        )}

        {error && <p className="rounded-ui border border-surface-line bg-surface-subtle px-3 py-2 text-ui-sm text-danger">{error}</p>}

        {loading ? (
          <p className="text-ui-sm text-ink">Loading…</p>
        ) : members.length === 0 ? (
          <p className="text-ui-sm text-ink">No active direct reports found.</p>
        ) : (
          <ul className="divide-y divide-surface-line">
            {members.map((m) => (
              <li key={m.id} className="flex min-h-[56px] items-center justify-between gap-3 py-2">
                <div className="min-w-0 break-words">
                  <p className="font-semibold text-ink">{m.full_name || m.id}</p>
                  <p className="text-ui-sm text-ink">{getRoleDisplayName(m.role as UserRole)}</p>
                </div>
                {selectedPeriod ? (
                  <Link
                    href={`/commissions/statement/${selectedPeriod}?user_id=${encodeURIComponent(m.id)}`}
                    className={buttonVariants({ variant: 'secondary' })}
                    aria-label={`View statement for ${m.full_name || m.id}`}
                  >
                    View statement
                  </Link>
                ) : (
                  <span className="text-ui-sm text-ink">No periods</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </SettingsSection>
    </SettingsShell>
  )
}
