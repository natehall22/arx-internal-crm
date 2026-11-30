'use client'

import { useOrgProfile } from '@/hooks/useOrgFeatures'
import { BASE_TERMS } from '@/lib/industry-profiles'

/**
 * The company's word for subcontractors on a screen with its OWN spelling. `w('Sub-contractor *', 'one')` returns that exact
 * text for the default (roofing) profile, and the profile's word ("Crew or sub") for any other. Never type a second spelling
 * table: the words live in lib/industry-profiles.ts (`terms.sub` / `terms.subs`).
 */
export function useSubWords() {
  const terms = useOrgProfile().terms
  const isBase = terms.subs === BASE_TERMS.subs
  return (baseText: string, which: 'one' | 'many', opts: { lower?: boolean; suffix?: string } = {}): string => {
    if (isBase) return baseText
    const word = which === 'one' ? terms.sub : terms.subs
    return (opts.lower ? word.toLowerCase() : word) + (opts.suffix ?? '')
  }
}
