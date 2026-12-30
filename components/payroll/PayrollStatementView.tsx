'use client'

import { Card } from '@/components/ui/card'
import { PHONE_CARDS } from '@/components/ui/phone-cards'
import { formatDate, formatDatesInText, formatDateShortYear } from '@/lib/format'
import type { PayrollStatementPayload } from '@/lib/payroll-statement'
import {
  adjustmentsLabel,
  formatPayrollMoney,
  formatParticipantRoleLabel,
  holdStatusClass,
  holdStatusLabel,
} from '@/lib/payroll-format'
import { getEasternDateIso } from '@/lib/eastern-datetime'
import { payWord } from '@/lib/payroll-pay-sheet'
import { hasAdvanceBack, payTaxLine, payTotalWord } from '@/lib/paid-as'


type OverrideDraft = Record<string, string>

type Props = {
  statement: PayrollStatementPayload | null
  loading?: boolean
  error?: string | null
  adminMode?: boolean
  overrideDrafts?: OverrideDraft
  onOverrideDraftChange?: (jobId: string, role: string, value: string) => void
  onSaveOverride?: (jobId: string, role: string) => void
  savingOverrideKey?: string | null
}

function overrideKey(jobId: string, role: string) {
  return `${jobId}|${role}`
}

/** "Oct 19 – Oct 25, 2026": the period's first and last day in company time. */
function formatPeriodDateRange(startAt: string, endAt: string) {
  const startDate = getEasternDateIso(startAt)
  const inclusiveEndDate = getEasternDateIso(
    new Date(new Date(endAt).getTime() - 1).toISOString()
  )
  return `${formatDateShortYear(startDate)} – ${formatDate(inclusiveEndDate)}`
}

export default function PayrollStatementView({
  statement,
  loading,
  error,
  adminMode,
  overrideDrafts = {},
  onOverrideDraftChange,
  onSaveOverride,
  savingOverrideKey,
}: Props) {
  if (loading) {
    return <p className="text-sm text-ink py-8 text-center">Loading statement…</p>
  }
  if (error) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
        {error}
      </div>
    )
  }
  if (!statement) {
    return (
      <p className="text-sm text-ink py-8 text-center">
        Select a period to view the commission statement.
      </p>
    )
  }

  const { period, rep, deals, hourly, periodUnits, totals, chargebacks, bonuses } = statement
  // Rep-facing words (Nathan 2026-12-17, legal): never "chargeback" on screen; the company's own pay-sheet words win, as in the PDF and email.
  const labels = statement.payLabels ?? {}
  const ADJ_WORD = payWord('commission_adjustments', labels)
  const COMMISSION_WORD = payWord('statement_commission', labels)
  // An open week has no final total yet.
  const totalWord = period.status === 'open' ? 'Pay so far' : payTotalWord(statement.paidAs, 'Net payout', hasAdvanceBack(statement.adjustments))
  const taxLine = payTaxLine(statement.paidAs, hasAdvanceBack(statement.adjustments))
  // A column that holds only dashes says nothing: drop it (the office keeps Override, where it types one).
  const has = {
    status: deals.some((d) => d.holdStatus),
    ntp: deals.some((d) => d.ntpDate),
    install: deals.some((d) => d.installDate),
    base: deals.some((d) => d.commissionableAmount != null),
    override: Boolean(adminMode) || deals.some((d) => d.overrideAmount != null),
  }
  const hasNonCommissionEarnings =
    (periodUnits?.total ?? 0) > 0 || (hourly?.total ?? 0) > 0

  return (
    <div className="space-y-6">
      {totals.hasDeficit && (
        <div
          className="rounded-card border border-red-300 bg-red-50 px-4 py-3 text-red-900"
          role="alert"
        >
          <p className="font-semibold">Deficit — {ADJ_WORD.toLowerCase()} exceed earnings</p>
          <p className="mt-1 text-sm">
            {totalWord} {formatPayrollMoney(totals.netPayout)} after{' '}
            {formatPayrollMoney(totals.chargebacksApplied)} in {ADJ_WORD.toLowerCase()}.
          </p>
        </div>
      )}

      <Card className="p-4">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 lg:grid-cols-4">
          <Fact label="Period" value={formatPeriodDateRange(period.startAt, period.endAt)} />
          <Fact label="Pay date" value={formatDate(period.payDate)} />
          <Fact label="Rep" value={rep.name} />
          <Fact label={totalWord} value={formatPayrollMoney(totals.netPayout)} big />
        </dl>
        {taxLine ? <p className="mt-3 text-ui-base text-ink">{taxLine}</p> : null}
      </Card>

      <section>
        <h2 className="text-lg font-semibold text-ink mb-3">Projected breakdown</h2>
        <Card className="p-4">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
          <Fact label={COMMISSION_WORD} value={formatPayrollMoney(totals.grossCommission)} />
          <Fact label="Hourly" value={formatPayrollMoney(totals.hourlyEarnings)} />
          {totals.periodUnitEarnings > 0 && (
            <Fact
              label="Sit / sale pay"
              value={formatPayrollMoney(totals.periodUnitEarnings)}
            />
          )}
          {totals.bonusEarnings > 0 && (
            <Fact
              label="Bonuses"
              value={formatPayrollMoney(totals.bonusEarnings)}
            />
          )}
          {(totals.adjustments ?? 0) !== 0 && (
            <Fact label={adjustmentsLabel(statement.adjustments)} value={formatPayrollMoney(totals.adjustments)} />
          )}
          <Fact
            label={ADJ_WORD}
            value={`−${formatPayrollMoney(totals.chargebacksApplied)}`}
          />
          <Fact label="Status" value={period.status.replace(/^./, (c) => c.toUpperCase())} />
        </dl>
        </Card>
      </section>

      {periodUnits && periodUnits.total > 0 && (
        <section>
          <h2 className="text-lg font-semibold text-ink mb-3">Sit &amp; sale pay</h2>
          <div className="rounded-card border border-surface-line bg-surface shadow-card p-4 max-sm:p-3 text-sm space-y-4">
            {periodUnits.components.map((row) => (
              <Row
                key={row.unitType}
                label={row.label}
                value={`${row.count} × ${formatPayrollMoney(row.rate)} = ${formatPayrollMoney(row.amount)}`}
              />
            ))}
            <Row label="Sit / sale subtotal" value={formatPayrollMoney(periodUnits.total)} bold />

            {periodUnits.lines.length > 0 && (
              <div className="overflow-x-auto rounded-box border border-surface-line bg-surface">
                <table className={`min-w-full text-sm ${PHONE_CARDS}`}>
                  <thead className="bg-inset text-left text-ink">
                    <tr>
                      <th className="px-3 py-2 font-medium">Customer</th>
                      <th className="px-3 py-2 font-medium">Pay type</th>
                      <th className="px-3 py-2 font-medium">Date</th>
                      <th className="px-3 py-2 font-medium text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {periodUnits.lines.map((line) => (
                      <tr key={`${line.unitType}-${line.opportunityId}-${line.contractId ?? 'sit'}`}>
                        <td className="px-3 py-2 font-medium text-ink">{line.customerName}</td>
                        <td data-label="Pay type" className="px-3 py-2 text-ink">{line.payTypeLabel}</td>
                        <td data-label="Date" className="px-3 py-2 tabular-nums text-ink">{line.eventDate ? formatDateShortYear(line.eventDate) : '—'}</td>
                        <td data-label="Amount" className="px-3 py-2 text-right tabular-nums font-medium">
                          {formatPayrollMoney(line.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}

      {hourly && (
        <section>
          <h2 className="text-lg font-semibold text-ink mb-3">Hourly earnings</h2>
          <div className="rounded-card border border-surface-line bg-surface shadow-card p-4 text-sm space-y-2">
            <Row
              label="Regular"
              value={`${hourly.regularHours} hrs × ${formatPayrollMoney(hourly.hourlyRate)} = ${formatPayrollMoney(hourly.regularEarnings)}`}
            />
            <Row
              label="Overtime"
              value={`${hourly.overtimeHours} hrs × ${formatPayrollMoney(hourly.hourlyRate * 1.5)} = ${formatPayrollMoney(hourly.overtimeEarnings)}`}
            />
            <Row label="Hourly subtotal" value={formatPayrollMoney(hourly.total)} bold />
            {hourly.notes && (
              <p className="text-ink pt-2 border-t">Notes: {formatDatesInText(hourly.notes)}</p>
            )}
          </div>
        </section>
      )}

      <section>
        <h2 className="text-lg font-semibold text-ink mb-3">Deals</h2>
        {deals.length === 0 ? (
          <p className="text-sm text-ink rounded-card border border-dashed border-surface-line p-6 text-center">
            {hasNonCommissionEarnings
              ? 'No job commission payouts this period. Customer-level sit/sale and hourly earnings are shown above.'
              : 'No payout lines for this period yet. Lock the period after jobs are ready, or confirm payout lines were generated.'}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-card border border-surface-line bg-surface shadow-card">
            <table className={`min-w-full text-sm ${PHONE_CARDS}`}>
              <thead className="bg-inset text-left text-ink">
                <tr>
                  <th className="px-3 py-2 font-medium">Customer</th>
                  {has.status ? <th className="px-3 py-2 font-medium">Status</th> : null}
                  {has.ntp ? <th className="px-3 py-2 font-medium">NTP</th> : null}
                  {has.install ? <th className="px-3 py-2 font-medium">Install</th> : null}
                  {has.base ? <th className="px-3 py-2 font-medium text-right">Commissionable</th> : null}
                  <th className="px-3 py-2 font-medium">Role</th>
                  <th className="px-3 py-2 font-medium text-right">Commission</th>
                  <th className="px-3 py-2 font-medium text-right">Premier</th>
                  {has.override ? <th className="px-3 py-2 font-medium text-right">Override</th> : null}
                  <th className="px-3 py-2 font-medium text-right">Deal total</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {deals.map((d) => {
                  const key = overrideKey(d.jobId, d.role)
                  return (
                    <tr key={`${d.jobId}-${d.role}`} className="text-ink">
                      <td className="px-3 py-2">
                        <div className="break-words font-medium">{d.customerName || '—'}</div>
                        <div className="break-words text-sm text-ink">{[d.jobNumber, d.address].filter(Boolean).join(' · ')}</div>
                      </td>
                      {has.status ? (<td data-label="Status" className="px-3 py-2">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-sm font-medium ${holdStatusClass(d.holdStatus)}`}
                        >
                          {holdStatusLabel(d.holdStatus)}
                        </span>
                      </td>) : null}
                      {has.ntp ? (<td data-label="NTP" className="px-3 py-2 tabular-nums">{d.ntpDate ? formatDateShortYear(d.ntpDate) : '—'}</td>) : null}
                      {has.install ? (<td data-label="Install" className="px-3 py-2 tabular-nums">{d.installDate ? formatDateShortYear(d.installDate) : '—'}</td>) : null}
                      {has.base ? (<td data-label="Commissionable" className="px-3 py-2 text-right tabular-nums">
                        {d.commissionableAmount != null
                          ? formatPayrollMoney(d.commissionableAmount)
                          : '—'}
                      </td>) : null}
                      <td data-label="Role" className="px-3 py-2">{formatParticipantRoleLabel(d.role)}</td>
                      <td data-label="Commission" className="px-3 py-2 text-right tabular-nums">
                        {formatPayrollMoney(d.revenueCommission)}
                      </td>
                      <td data-label="Premier" className="px-3 py-2 text-right tabular-nums">
                        {formatPayrollMoney(d.premierPricingCommission)}
                      </td>
                      {has.override ? (<td data-label="Override" className="px-3 py-2 text-right tabular-nums">
                        {adminMode && onOverrideDraftChange && onSaveOverride ? (
                          <div className="flex items-center justify-end gap-1">
                            <input
                              type="number"
                              step="0.01"
                              className="w-24 rounded border px-2 py-1 text-right text-sm max-sm:min-h-tap max-sm:w-32 max-sm:text-base"
                              value={
                                overrideDrafts[key] ??
                                (d.overrideAmount != null ? String(d.overrideAmount) : '')
                              }
                              onChange={(e) =>
                                onOverrideDraftChange(d.jobId, d.role, e.target.value)
                              }
                            />
                            <button
                              type="button"
                              disabled={savingOverrideKey === key}
                              onClick={() => onSaveOverride(d.jobId, d.role)}
                              className="text-sm text-brand-700 hover:text-brand-900 max-sm:min-h-tap max-sm:min-w-tap max-sm:text-sm disabled:text-ink disabled:bg-gray-200 disabled:cursor-not-allowed"
                            >
                              Save
                            </button>
                          </div>
                        ) : (
                          d.overrideAmount != null ? formatPayrollMoney(d.overrideAmount) : '—'
                        )}
                      </td>) : null}
                      <td data-label="Deal total" className="px-3 py-2 text-right tabular-nums font-medium">
                        {formatPayrollMoney(d.dealTotal)}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {bonuses.length > 0 && (
        <section>
          <h2 className="text-lg font-semibold text-ink mb-3">Bonuses</h2>
          <ul className="text-sm space-y-2 divide-y divide-surface-line rounded-card border border-surface-line bg-surface shadow-card">
            {bonuses.map((b) => (
              <li
                key={b.id}
                className="px-4 py-2 flex justify-between gap-4 border-l-4 border-l-green-500"
              >
                <span className="text-ink">{formatDatesInText(b.description || b.bonusType)}</span>
                <span className="tabular-nums font-medium text-green-700">
                  {formatPayrollMoney(b.amount)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {chargebacks.length > 0 && (
        <section>
          <h2 className="text-lg font-semibold text-ink mb-3">{ADJ_WORD}</h2>
          <ul className="text-sm space-y-2 divide-y divide-surface-line rounded-card border border-surface-line bg-surface shadow-card">
            {chargebacks.map((c) => (
              <li key={c.chargebackId} className="px-4 py-2 flex justify-between gap-4">
                <span className="min-w-0 break-words text-ink">{formatDatesInText(`${payWord('advance_recovered', labels)}${[c.jobLabel, c.reason].filter(Boolean).length ? `: ${[c.jobLabel, c.reason].filter(Boolean).join(', ')}` : ''}`)}</span>
                <span className="tabular-nums font-medium text-red-700">
                  −{formatPayrollMoney(c.appliedAmount)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

    </div>
  )
}

/** `big` (the total): its own row on a phone, and the number never breaks. */
function Fact({ label, value, big }: { label: string; value: string; big?: boolean }) {
  return (
    <div className={`min-w-0 ${big ? 'max-sm:col-span-2' : ''}`}>
      <dt className="text-sm text-ink">{label}</dt>
      <dd className={`tabular-nums text-ink ${big ? 'whitespace-nowrap text-ui-xl font-bold' : 'break-words font-semibold'}`}>{value}</dd>
    </div>
  )
}

function Row({
  label,
  value,
  bold,
}: {
  label: string
  value: string
  bold?: boolean
}) {
  return (
    <div className={`flex justify-between gap-4 max-sm:flex-wrap max-sm:gap-x-3 max-sm:[&>span:last-child]:ml-auto ${bold ? 'font-semibold text-ink' : ''}`}>
      <span className="text-ink">{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  )
}
