import { TONE_CLASS } from '@/lib/status'
import { formatDateTimeInTimezone } from '@/lib/timezone'

export type InspectionResult = {
  outcome: string
  both_dms_present: boolean | null
  absent_dm_name: string | null
  damage_found: string | null
  roof_slopes: string | null
  homeowner_emotional_state: string | null
  consequence_questions_asked: boolean | null
  insurance_mentioned: boolean | null
  urgency_level: string | null
  notes: string | null
  submitted_at: string | null
}

const OUTCOME_LABELS: Record<string, string> = {
  approved: 'Approved — Ready to Close',
  denied: 'Denied',
  follow_up: 'Follow-Up Needed',
  not_home: 'Not Home',
  cancelled: 'Cancelled',
  other: 'Other',
}

const OUTCOME_COLORS: Record<string, string> = {
  approved: TONE_CLASS.success,
  denied: TONE_CLASS.danger,
  follow_up: TONE_CLASS.info,
  not_home: TONE_CLASS.warning,
  cancelled: TONE_CLASS.neutral,
  other: TONE_CLASS.neutral,
}

const Detail = ({ label, value, className = '' }: { label: string; value: string; className?: string }) => (
  <div className={className}>
    <span className="block text-xs text-ink">{label}</span>
    <span className="text-sm text-ink">{value}</span>
  </div>
)
const boolDisplay = (v: boolean | null) => (v === null ? '—' : v ? 'Yes' : 'No')

/**
 * What was filled in on the old close visit debrief (May to June 2026). The form is gone: photos and findings are in the roof report. Read only,
 * and only on a deal that has one.
 */
export default function InspectionResultReadOnlyCard({ result: existing, timeZone, cardClass, titleClass }: { result: InspectionResult | null; timeZone: string; cardClass: string; titleClass: string }) {
  if (!existing?.submitted_at) return null
  return (
    <div className={cardClass}>
      <h2 className={`${titleClass} mb-4`}>Close visit debrief</h2>
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <span className={`px-3 py-1 rounded-full text-sm font-semibold ${OUTCOME_COLORS[existing.outcome] || 'bg-gray-100 text-gray-700'}`}>
            {OUTCOME_LABELS[existing.outcome] ?? existing.outcome}
          </span>
          <span className="text-xs text-ink">Submitted {formatDateTimeInTimezone(existing.submitted_at, timeZone)}</span>
        </div>

        {(existing.outcome === 'approved' || existing.outcome === 'follow_up') && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm border rounded-lg p-4 bg-gray-50">
            <Detail label="Both DMs Present" value={boolDisplay(existing.both_dms_present)} />
            {!existing.both_dms_present && existing.absent_dm_name && (
              <Detail label="Absent DM" value={existing.absent_dm_name} />
            )}
            {existing.damage_found && <Detail label="Damage Found" value={existing.damage_found} />}
            {existing.roof_slopes && <Detail label="Roof Slopes" value={existing.roof_slopes} />}
            {existing.homeowner_emotional_state && (
              <Detail label="Homeowner Mood" value={existing.homeowner_emotional_state} />
            )}
            <Detail label="Consequence Qs" value={boolDisplay(existing.consequence_questions_asked)} />
            <Detail label="Insurance Mentioned" value={boolDisplay(existing.insurance_mentioned)} />
            {existing.urgency_level && (
              <Detail
                label="Urgency"
                value={existing.urgency_level.charAt(0).toUpperCase() + existing.urgency_level.slice(1)}
              />
            )}
            {existing.notes && <Detail label="Notes" value={existing.notes} className="col-span-full" />}
          </div>
        )}
      </div>
    </div>
  )
}
