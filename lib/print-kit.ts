/**
 * Print Kit pieces: what each printed piece says, per company. ONE place.
 * Roofing (no profile stored = the original company) keeps its pieces exactly as they were — the door-drop letter and the
 * appointment card's own words. Any other profile gets the company's own name and logo (lib/org-brand.ts, orgLogoHref) and
 * its profile words; the door-drop letter is roofing copy (roof evaluation, storm, insurance), so it is roofing-only.
 */
import type { ResolvedOrgProfile } from '@/lib/org-profile'

export type PrintKitBrand = { companyName: string; logoHref: string | null; cardTagline: string; cardRole: string; useShield: boolean }

/** The original company's card words (verbatim); `useShield` = its own shield image, used only for roofing. */
export function printKitBrand(profile: Pick<ResolvedOrgProfile, 'id' | 'label' | 'terms'>, org: { name: string; logoHref: string | null; original?: boolean }): PrintKitBrand {
  // `original` (usesOriginalCompanyAssets) unknown/unset = not original: the company's own words.
  if (profile.id === 'roofing' && org.original === true) {
    return { companyName: 'ARX Roofing & Exteriors', logoHref: null, cardTagline: 'Free Inspection', cardRole: 'Roofing Specialist', useShield: true }
  }
  return { companyName: org.name, logoHref: org.logoHref, cardTagline: `Free ${profile.terms.inspection}`, cardRole: `${profile.label} specialist`, useShield: false }
}

/** The door-drop letter is roofing copy: only the roofing profile offers it. */
export function doorDropAvailable(profile: Pick<ResolvedOrgProfile, 'id'>): boolean {
  return profile.id === 'roofing'
}

/**
 * Nothing in the Print Kit is offered unless this is the original company on the roofing profile (its pieces are roofing copy and its artwork).
 * Every other company sees an empty kit ("Nothing to print yet.") with no roofing words. `original` unknown/unset = not original.
 */
export function printKitAvailable(profile: Pick<ResolvedOrgProfile, 'id'>, original: boolean | undefined): boolean {
  return profile.id === 'roofing' && original === true
}

export const PRINT_KIT_EMPTY_TEXT = 'Nothing to print yet.'

/** The card's circle-one choices: Free inspection always; Soft wash only when door soft wash is set up (switch on + template and sub picked). */
export function appointmentKinds(brand: Pick<PrintKitBrand, 'cardTagline'>, softWashOn: boolean): string[] {
  return softWashOn ? [brand.cardTagline, 'Soft wash'] : [brand.cardTagline]
}
