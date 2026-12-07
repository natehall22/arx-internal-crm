/**
 * Print Kit pieces: what each printed piece says, per company. ONE place.
 * The appointment card carries the company's own name, its document logo (brand kit, else its uploaded logo: kitLogoHref) and
 * its card words: the brand kit's (`printCard`, lib/org-brand-kit.ts) when it has them, else its profile words. The door-drop
 * letter is roofing copy (roof evaluation, storm, insurance), so it is roofing-only.
 */
import type { PrintCardCopy } from '@/lib/org-brand-kit'
import type { ResolvedOrgProfile } from '@/lib/org-profile'

export type PrintKitBrand = {
  companyName: string
  logoHref: string | null
  cardTagline: string
  cardRole: string
  /** The sample marketer the card opens with (the company's own kit), else blank. */
  sampleMarketer: { name: string; phone: string } | null
}

export function printKitBrand(
  profile: Pick<ResolvedOrgProfile, 'label' | 'terms'>,
  org: { name: string; logoHref: string | null; printCard: PrintCardCopy | null }
): PrintKitBrand {
  return {
    companyName: org.name,
    logoHref: org.logoHref,
    cardTagline: org.printCard?.cardTagline ?? `Free ${profile.terms.inspection}`,
    cardRole: org.printCard?.cardRole ?? `${profile.label} specialist`,
    sampleMarketer: org.printCard?.sampleMarketer ?? null,
  }
}

/** The door-drop letter is roofing copy: only the roofing profile offers it. */
export function doorDropAvailable(profile: Pick<ResolvedOrgProfile, 'id'>): boolean {
  return profile.id === 'roofing'
}
