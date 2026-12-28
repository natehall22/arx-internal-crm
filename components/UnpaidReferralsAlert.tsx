'use client'

import { X } from 'lucide-react'
import { useState, useEffect } from 'react'
import Link from 'next/link'

import { Card } from '@/components/ui/card'
import { parseDateValue } from '@/lib/timezone'

interface UnpaidReferral {
  id: string
  referrer_name: string | null
  referred_name: string
  bonus_amount: number
  install_date: string
  days_since_install: number
  referrer_customer_id: string
}

const money = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' })

function daysSince(installDate: string): number {
  const diffMs = Date.now() - parseDateValue(installDate).getTime()
  return Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)))
}

export default function UnpaidReferralsAlert() {
  const [unpaidReferrals, setUnpaidReferrals] = useState<UnpaidReferral[]>([])
  const [loading, setLoading] = useState(true)
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    loadUnpaidReferrals()
  }, [])

  // Read on the server (GET /api/referrals/unpaid: owner / admin / managers / operations; everyone else gets an empty list).
  // A failed read shows nothing: this is a nudge, and a false "nothing owed" banner would be worse than none.
  const loadUnpaidReferrals = async () => {
    let data: Array<Omit<UnpaidReferral, 'days_since_install'>> = []
    try {
      const res = await fetch('/api/referrals/unpaid', { cache: 'no-store' })
      const body = (await res.json().catch(() => ({}))) as { referrals?: typeof data }
      if (!res.ok || !Array.isArray(body.referrals)) {
        console.warn('Unpaid referrals alert: could not load', res.status)
        setLoading(false)
        return
      }
      data = body.referrals
    } catch {
      setLoading(false)
      return
    }

    setUnpaidReferrals(
      (data || []).map((referral) => ({
        ...referral,
        bonus_amount: Number(referral.bonus_amount) || 0,
        days_since_install: daysSince(referral.install_date),
      }))
    )
    setLoading(false)
  }

  if (loading || dismissed || unpaidReferrals.length === 0) {
    return null
  }

  const totalOwed = unpaidReferrals.reduce((sum, r) => sum + r.bonus_amount, 0)

  const n = unpaidReferrals.length
  return (
    <Card role="region" aria-label="Unpaid referrals" className="mb-6 p-4 sm:p-5" data-unpaid-referrals>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-ui-lg font-semibold text-ink">{n} unpaid {n === 1 ? 'referral needs' : 'referrals need'} attention</h3>
          <p className="mt-0.5 text-ui-sm text-ink">Total owed: <span className="font-semibold tabular-nums">{money(totalOwed)}</span></p>
        </div>
        <button type="button" onClick={() => setDismissed(true)} aria-label="Dismiss" className="-mr-2 -mt-2 inline-flex min-h-tap min-w-tap shrink-0 items-center justify-center rounded-ui text-ink-muted hover:bg-inset">
          <X aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} />
        </button>
      </div>
      <ul className="mt-2 divide-y divide-surface-line border-t border-surface-line">
        {unpaidReferrals.slice(0, 3).map((referral) => (
          <li key={referral.id} className="flex items-center justify-between gap-3 py-2.5 text-ui-sm text-ink">
            <span className="min-w-0 break-words">
              <span className="font-semibold">{referral.referrer_name || 'Unknown'}</span> referred {referral.referred_name} ({referral.days_since_install} days ago)
            </span>
            <span className="shrink-0 font-semibold tabular-nums">{money(referral.bonus_amount)}</span>
          </li>
        ))}
      </ul>
      {n > 3 ? <p className="text-ui-sm text-ink">{n - 3} more not listed.</p> : null}
      <Link href={`/customers/${unpaidReferrals[0].referrer_customer_id}?tab=referrals`} className="inline-flex min-h-tap items-center text-ui-sm font-semibold text-ink underline underline-offset-4">
        View referrals
      </Link>
    </Card>
  )
}
