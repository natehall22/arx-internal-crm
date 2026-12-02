/**
 * Which bonus programs a company runs, as words. ONE home for the Money → Bonuses intro and the payroll hub link, so a
 * company that does not use a program never reads its name.
 * The setter ramp belongs to door-knocking setters, so it follows `canvassing`. Manual bonuses exist for everyone.
 * (The Sisu 444 bonus was retired 2026-12-02 and is no longer named.)
 */
import type { OrgFeatures } from '@/lib/org-features'

type Programs = Pick<OrgFeatures, 'canvassing'>

function programNames(f: Programs): string[] {
  return f.canvassing ? ['setter ramp'] : []
}

/** "Review and approve every bonus line before payroll locks: setter ramp and manual bonuses." (programs it uses only). */
export function bonusIntro(f: Programs): string {
  const names = programNames(f)
  if (names.length === 0) return 'Review and approve every bonus line before payroll locks.'
  return `Review and approve every bonus line before payroll locks: ${names.join(', ')} and manual bonuses.`
}

/** The payroll hub's link text: "Bonuses (setter ramp, manual)" → "Bonuses" when it uses no program. */
export function bonusLinkLabel(f: Programs): string {
  const names = programNames(f)
  return names.length === 0 ? 'Bonuses' : `Bonuses (${[...names, 'manual'].join(', ')})`
}
