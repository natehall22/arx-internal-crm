import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui'
import type { IndustryProfileId } from '@/lib/industry-profiles'
import { PRODUCT_NAME } from '@/lib/product'

export type OrgProfileCardProps = {
  /** `unknownStoredId`: a stored profile this build doesn't know — the company runs on `label` (roofing) defaults. */
  current: { id: IndustryProfileId; label: string; description: string; unknownStoredId?: string | null }
}

/**
 * Settings → Industry profile. READ-ONLY: the business type is set by the platform (/support → Plans, lib/support/profile.ts),
 * not by the company, so this card has no control and no route behind it.
 */
export default function OrgProfileCard({ current }: OrgProfileCardProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Industry profile</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-ui-base text-ink">
          Your business type: <span className="font-semibold">{current.label}</span> — {current.description}
        </p>
        {current.unknownStoredId && (
          <p className="text-ui-base font-semibold text-danger" role="status">
            Your company has a business type this version doesn’t know (“{current.unknownStoredId}”), so it runs on {current.label} defaults. Contact support.
          </p>
        )}
        <p className="text-ui-sm text-ink">Set by {PRODUCT_NAME}. Contact support to change it.</p>
      </CardContent>
    </Card>
  )
}
