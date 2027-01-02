'use client'

import { createContext, createElement, useContext, type ReactNode } from 'react'

import { useOrgProfile } from '@/hooks/useOrgFeatures'
import { inspectionsSetLabel, roofingOr, t, type ClientOrgProfile } from '@/lib/org-profile'

/**
 * The company's words on the Sisu screens (industry profile): roofing keeps "Setters", "Closers" and "Inspections Set"
 * exactly; a service company reads "Field reps", "Salespeople" and its own appointment word (the same helpers as the
 * dashboard scoreboard). No provider (harness, tests) = roofing.
 */
export const SisuProfileContext = createContext<ClientOrgProfile | null>(null)
export type SisuWords = { lane: (tab: string) => string; inspectionsSet: string; inspections: string; inspection: string }
export function sisuWords(p: ClientOrgProfile | null): SisuWords {
  const rw = (roofing: string, other: string) => roofingOr(p, roofing, other)
  return {
    lane: (tab) => (tab === 'setters' ? rw('Setters', 'Field reps') : rw('Closers', 'Salespeople')),
    inspectionsSet: inspectionsSetLabel(p),
    inspections: rw('inspections', `${t(p, 'inspection').toLowerCase()}s`),
    inspection: rw('inspection', t(p, 'inspection').toLowerCase()),
  }
}
export function useSisuWords(): SisuWords {
  return sisuWords(useContext(SisuProfileContext))
}

/** The company's words for every Sisu page (app/sisu/layout.tsx), its pop-ups and person pages included. */
export function SisuProfileProvider({ profile, children }: { profile: ClientOrgProfile; children: ReactNode }) {
  return createElement(SisuProfileContext.Provider, { value: useOrgProfile(profile) }, children)
}
