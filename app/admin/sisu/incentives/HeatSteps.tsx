'use client'

/** The four steps of the new / edit heat dialog. */
import type React from 'react'

import { Checkbox } from '@/components/ui/checkbox'
import { Input, Select, Textarea } from '@/components/ui/field'
import { cn } from '@/lib/cn'
import { formatDate } from '@/lib/format'
import { isHeatMetric } from '@/lib/sisu-heat-input'
import type { HeatRewardType, HeatTriggerMetric } from '@/lib/types/incentive'

import { ELIGIBLE_ROLE_OPTIONS, REWARD_TYPE_LABELS, THRESHOLD_LABELS, TRIGGER_METRIC_LABELS, rewardHasNoAmount, rewardSummary, type HeatFormState } from './labels'

export function HeatStep1({
  form,
  setForm,
  metrics,
}: {
  form: HeatFormState
  setForm: React.Dispatch<React.SetStateAction<HeatFormState>>
  /** What this company may count now (the server's `heatOptions.metrics`; soft wash sales only with the switch on). */
  metrics: HeatTriggerMetric[]
}) {
  return (
    <div className="space-y-4">
      <h3 className="text-ui-lg font-semibold text-ink">Step 1 of 4: what are we rewarding?</h3>
      <div>
        <label className="mb-1.5 block text-ui-sm font-semibold text-ink">Name</label>
        <Input
          type="text"
          value={form.name}
          onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
          placeholder="e.g., June Inspection Blitz"
        />
      </div>
      <div>
        <label className="mb-1.5 block text-ui-sm font-semibold text-ink">
          Description <span className="font-normal text-ink-muted">(optional)</span>
        </label>
        <Textarea
          value={form.description}
          onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
          rows={2}
          placeholder="Short description shown to the team"
        />
      </div>
      <div>
        <label className="mb-1.5 block text-ui-sm font-semibold text-ink">Trigger metric</label>
        <Select
          value={form.trigger_metric}
          onChange={(e) =>
            setForm((p) => ({ ...p, trigger_metric: e.target.value as HeatTriggerMetric }))
          }
        >
          {(Object.entries(TRIGGER_METRIC_LABELS) as [HeatTriggerMetric, string][])
            // What the server offers this company (lib/sisu-heat-input.ts heatMetricsFor); an old heat keeps showing its own metric.
            .filter(([value]) => (isHeatMetric(value) && metrics.includes(value)) || value === form.trigger_metric)
            .map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ),
          )}
        </Select>
      </div>
      <div>
        <label className="mb-1.5 block text-ui-sm font-semibold text-ink">
          {THRESHOLD_LABELS[form.trigger_metric]}
        </label>
        <Input
          type="number"
          value={form.threshold}
          onChange={(e) => setForm((p) => ({ ...p, threshold: e.target.value }))}
          placeholder="e.g., 10"
          min="0"
          step={form.trigger_metric === 'close_rate' ? '0.1' : '1'}
        />
      </div>
    </div>
  )
}

export function HeatStep2({
  form,
  setForm,
  canSetMoney,
  rewardTypes,
  prizeItems,
}: {
  form: HeatFormState
  setForm: React.Dispatch<React.SetStateAction<HeatFormState>>
  /** Only owners / admins may put money on a heat; others see recognition and prize only (the route enforces the same rule). */
  canSetMoney: boolean
  /** Reward types the server offers this person (`heatOptions.rewardTypes`); an edited heat keeps its own. */
  rewardTypes: HeatRewardType[]
  /** Prize store items to pick a prize from. */
  prizeItems: Array<{ id: string; name: string }>
}) {
  const types = rewardTypes.includes(form.reward_type) ? rewardTypes : [...rewardTypes, form.reward_type]
  return (
    <div className="space-y-4">
      <h3 className="text-ui-lg font-semibold text-ink">Step 2 of 4: what is the reward?</h3>
      <div>
        <label className="mb-1.5 block text-ui-sm font-semibold text-ink">Reward type</label>
        <div className="grid grid-cols-2 gap-2">
          {types.map((rt) => (
            <button
              key={rt}
              type="button"
              aria-pressed={form.reward_type === rt}
              onClick={() => setForm((p) => ({ ...p, reward_type: rt }))}
              className={cn('min-h-tap rounded-ui border px-3 py-2 text-ui-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent', form.reward_type === rt ? 'border-accent bg-accent-soft font-semibold ring-1 ring-accent' : 'border-surface-line bg-surface font-medium hover:bg-inset')}
            >
              {REWARD_TYPE_LABELS[rt]}
            </button>
          ))}
        </div>
      </div>
      {!canSetMoney && (
        <p className="text-ui-sm text-ink">Cash and gift-card rewards are set by an owner or admin.</p>
      )}
      {form.reward_type === 'prize' && (
        <div className="space-y-3">
          {prizeItems.length > 0 && (
            <div>
              <label htmlFor="heat-prize-pick" className="mb-1.5 block text-ui-sm font-semibold text-ink">Pick from the prize store</label>
              <Select
                id="heat-prize-pick"
                value={prizeItems.some((i) => i.name === form.reward_note) ? form.reward_note : ''}
                onChange={(e) => setForm((p) => ({ ...p, reward_note: e.target.value }))}
              >
                <option value="">Type a prize instead</option>
                {prizeItems.map((i) => (
                  <option key={i.id} value={i.name}>{i.name}</option>
                ))}
              </Select>
            </div>
          )}
          <div>
            <label htmlFor="heat-prize-name" className="mb-1.5 block text-ui-sm font-semibold text-ink">Prize</label>
            <Input
              id="heat-prize-name"
              type="text"
              maxLength={80}
              value={form.reward_note}
              onChange={(e) => setForm((p) => ({ ...p, reward_note: e.target.value }))}
              placeholder="e.g., Company hat"
            />
            <p className="mt-1 text-ui-sm text-ink-muted">Winners show up in the prize store for the owner to approve and hand out. No money, no points.</p>
          </div>
        </div>
      )}
      {!rewardHasNoAmount(form.reward_type) && (
        <div>
          <label className="mb-1.5 block text-ui-sm font-semibold text-ink">
            Reward amount ($)
          </label>
          <Input
            type="number"
            value={form.reward_amount}
            onChange={(e) => setForm((p) => ({ ...p, reward_amount: e.target.value }))}
            placeholder="e.g., 100"
            min="0"
            step="1"
          />
        </div>
      )}
      {form.reward_type !== 'prize' && <div>
        <label className="mb-1.5 block text-ui-sm font-semibold text-ink">
          Reward note <span className="font-normal text-ink-muted">(optional)</span>
        </label>
        <Input
          type="text"
          value={form.reward_note}
          onChange={(e) => setForm((p) => ({ ...p, reward_note: e.target.value }))}
          placeholder='e.g., "Amazon gift card via manager"'
        />
      </div>}
    </div>
  )
}

export function HeatStep3({
  form,
  setForm,
}: {
  form: HeatFormState
  setForm: React.Dispatch<React.SetStateAction<HeatFormState>>
}) {
  const toggleRole = (role: string) => {
    setForm((p) => ({
      ...p,
      eligible_roles: p.eligible_roles.includes(role)
        ? p.eligible_roles.filter((r) => r !== role)
        : [...p.eligible_roles, role],
    }))
  }

  const setAllRoles = () => {
    setForm((p) => ({
      ...p,
      eligible_roles:
        p.eligible_roles.length === ELIGIBLE_ROLE_OPTIONS.length
          ? []
          : ELIGIBLE_ROLE_OPTIONS.map((o) => o.value),
    }))
  }

  return (
    <div className="space-y-4">
      <h3 className="text-ui-lg font-semibold text-ink">Step 3 of 4: who and when?</h3>
      <div>
        <label className="mb-1.5 block text-ui-sm font-semibold text-ink">
          Eligible roles{' '}
          <span className="font-normal text-ink-muted">(empty = all roles eligible)</span>
        </label>
        <div>
          <label className="flex min-h-tap cursor-pointer items-center gap-3">
            <Checkbox
              checked={form.eligible_roles.length === ELIGIBLE_ROLE_OPTIONS.length}
              onChange={setAllRoles}
            />
            <span className="text-ui-base font-medium text-ink">All Roles</span>
          </label>
          {ELIGIBLE_ROLE_OPTIONS.map((opt) => (
            <label key={opt.value} className="ml-6 flex min-h-tap cursor-pointer items-center gap-3">
              <Checkbox
                checked={form.eligible_roles.includes(opt.value)}
                onChange={() => toggleRole(opt.value)}
              />
              <span className="text-ui-base text-ink">{opt.label}</span>
            </label>
          ))}
        </div>
      </div>
      <div>
        <label className="flex min-h-tap cursor-pointer items-center gap-3">
          <Checkbox
            checked={form.is_public}
            onChange={(e) => setForm((p) => ({ ...p, is_public: e.target.checked }))}
          />
          <div>
            <span className="text-ui-base font-medium text-ink">Visible on leaderboard</span>
            <p className="text-ui-sm text-ink-muted">Team members can see this Heat and their progress</p>
          </div>
        </label>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label className="mb-1.5 block text-ui-sm font-semibold text-ink">Start date</label>
          <Input
            type="date"
            value={form.starts_at}
            onChange={(e) => setForm((p) => ({ ...p, starts_at: e.target.value }))}
          />
        </div>
        <div>
          <label className="mb-1.5 block text-ui-sm font-semibold text-ink">End date</label>
          <Input
            type="date"
            value={form.ends_at}
            onChange={(e) => setForm((p) => ({ ...p, ends_at: e.target.value }))}
          />
        </div>
      </div>
    </div>
  )
}

export function HeatStep4({
  form,
}: {
  form: HeatFormState
}) {
  return (
    <div className="space-y-4">
      <h3 className="text-ui-lg font-semibold text-ink">Step 4 of 4: review and publish</h3>
      <div className="space-y-3 rounded-box bg-inset p-4 text-ui-sm">
        <div className="flex justify-between gap-4">
          <span className="text-ink-muted">Name</span>
          <span className="min-w-0 break-words text-right font-medium text-ink">{form.name || '—'}</span>
        </div>
        {form.description && (
          <div className="flex justify-between gap-4">
            <span className="text-ink-muted">Description</span>
            <span className="min-w-0 break-words text-right font-medium text-ink">{form.description}</span>
          </div>
        )}
        <div className="flex justify-between gap-4">
          <span className="text-ink-muted">Metric</span>
          <span className="min-w-0 break-words text-right font-medium text-ink">
            {TRIGGER_METRIC_LABELS[form.trigger_metric]}
          </span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-ink-muted">Threshold</span>
          <span className="min-w-0 break-words text-right font-medium text-ink">{form.threshold || '—'}</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-ink-muted">Reward</span>
          <span className="min-w-0 break-words text-right font-medium text-ink">
            {form.reward_type === 'recognition'
              ? 'Recognition Only'
              : form.reward_type === 'prize'
                ? rewardSummary(form)
                : `${form.reward_type === 'cash' ? 'Cash' : 'Gift Card'} — $${form.reward_amount || '0'}`}
          </span>
        </div>
        {form.reward_note && form.reward_type !== 'prize' && (
          <div className="flex justify-between gap-4">
            <span className="text-ink-muted">Note</span>
            <span className="min-w-0 break-words text-right font-medium text-ink">{form.reward_note}</span>
          </div>
        )}
        <div className="flex justify-between gap-4">
          <span className="text-ink-muted">Eligible roles</span>
          <span className="min-w-0 break-words text-right font-medium text-ink">
            {form.eligible_roles.length === 0
              ? 'All roles'
              : form.eligible_roles
                  .map((r) => ELIGIBLE_ROLE_OPTIONS.find((o) => o.value === r)?.label ?? r)
                  .join(', ')}
          </span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-ink-muted">Leaderboard</span>
          <span className="min-w-0 break-words text-right font-medium text-ink">{form.is_public ? 'Visible' : 'Hidden'}</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-ink-muted">Dates</span>
          <span className="min-w-0 break-words text-right font-medium text-ink">
            {formatDate(form.starts_at)} to {formatDate(form.ends_at)}
          </span>
        </div>
      </div>
    </div>
  )
}
