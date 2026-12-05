import { BUILDER_LOT_STEPS } from '@/lib/builder-customer'

/** A builder's progress line in the header, in place of the homeowner stepper: how many lots, and the steps each lot goes through. */
export default function BuilderProgress({ line, hasLots }: { line: string; hasLots: boolean }) {
  return (
    <div className="mt-2" data-testid="builder-progress">
      <p className="text-ui-sm font-semibold text-ink">{line}</p>
      {hasLots ? <p className="text-ui-sm text-ink">Each lot: {BUILDER_LOT_STEPS.join(' → ')}</p> : null}
    </div>
  )
}
