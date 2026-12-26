import { volumeBonusTierMetric } from '@/lib/calculate-commission-from-plan'

type TierBounds = { min_volume: number; max_volume: number | null; tier_metric?: string | null }

/** Human-readable range for tier rows (min/max semantics depend on metric). */
export function formatVolumeBonusTierRange(
  tier: TierBounds,
  opts?: { nextMinVolume?: number | null }
): string {
  const m = volumeBonusTierMetric(tier.tier_metric)
  const min = tier.min_volume
  const max = tier.max_volume
  const hi =
    max != null
      ? max
      : opts?.nextMinVolume != null
        ? opts.nextMinVolume - 1
        : null
  if (m === 'sits') return hi != null ? `${min} – ${hi} sits` : `${min}+ sits`
  if (m === 'closing_rate') return hi != null ? `${min}% – ${hi}% close rate` : `${min}%+ close rate`
  // Payroll pays nothing on a row without a supported metric — say so rather than
  // render it as if it were a live tier.
  return 'Inactive tier (no sits / close-rate metric)'
}
