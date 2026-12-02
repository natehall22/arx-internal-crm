import { FILE_TABS, isFileTab, type FileTab } from '@/lib/customer-file/access'
import type { StageStep } from '@/lib/customer-file/stage'

/**
 * The Customer File is ONE page of sections (Podio style). A section is the old tab's content: overview, sales, job, money, files.
 * Notes are not a section: they are the timeline rail (desktop) and the Notes block (phone). Pure and client-safe.
 */
export type SectionTab = Exclude<FileTab, 'notes'>

export function sectionTabs(tabs: FileTab[]): SectionTab[] {
  return tabs.filter((t): t is SectionTab => t !== 'notes')
}

/** `?open=job,money` -> valid section names (unknown words dropped). */
export function parseOpenParam(v: string | string[] | null | undefined): SectionTab[] | null {
  if (v == null) return null
  const raw = Array.isArray(v) ? v.join(',') : v
  return raw.split(',').map((s) => s.trim()).filter((s): s is SectionTab => isFileTab(s) && s !== 'notes')
}

/** Saved per-person choice (users.ui_prefs.fileSections); anything that is not a list of section names counts as nothing saved. */
export function savedSections(prefs: Record<string, unknown> | null | undefined): SectionTab[] | null {
  const v = prefs?.fileSections
  if (!Array.isArray(v)) return null
  return v.filter((s): s is SectionTab => typeof s === 'string' && (FILE_TABS as readonly string[]).includes(s) && s !== 'notes')
}

/** The section that owns the deal's current stage (the first step not done); overview when the deal is finished. */
export function currentStageSection(stages: StageStep[], fallback: FileTab): SectionTab {
  const cur = stages.find((s) => s.state === 'current')
  const t = cur?.tab ?? fallback
  return t === 'notes' ? 'overview' : t
}

/**
 * Which sections are open: this visit's `?open=` wins, else what the person left open last time, else only the current stage's
 * section. An old tab URL (`focus`) always opens its own section. Only sections the viewer may open are ever returned.
 */
export function resolveOpen(a: { allowed: SectionTab[]; urlOpen: SectionTab[] | null; saved: SectionTab[] | null; focus: FileTab | null; current: SectionTab }): SectionTab[] {
  const base = a.urlOpen ?? a.saved ?? [a.current]
  const withFocus = a.focus && a.focus !== 'notes' ? Array.from(new Set([...base, a.focus])) : base
  return a.allowed.filter((t) => withFocus.includes(t))
}

export function toggleSection(open: SectionTab[], t: SectionTab): SectionTab[] {
  return open.includes(t) ? open.filter((x) => x !== t) : [...open, t]
}

/** What the notes composer is working beside: the section that owns the deal's current step (money / files count as 'other'). */
export function surfaceOfSection(t: SectionTab): 'sales' | 'job' | 'overview' | 'other' {
  return t === 'sales' || t === 'job' || t === 'overview' ? t : 'other'
}
