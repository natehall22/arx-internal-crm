/**
 * The report builder's one save path. Rules: the latest words are always saved (a change made while a save is in flight is sent right
 * after it); "saved" is only said when the server has the latest words; a lost reply is recognised by comparing content, never by
 * reloading over what the person typed; and unsaved words are kept on the phone (the draft) until the server has them.
 */
import { normalizeReportDoc, type ReportDoc } from './types'

export type SaveState = 'saved' | 'saving' | 'error'

export interface ReportDraft {
  /** The report as last saved when the typing started: what tells this person's changes from somebody else's. */
  baseDoc: ReportDoc
  doc: ReportDoc
  /** Docs sent whose reply never came: the server may already hold one of them. */
  sent: ReportDoc[]
}

export interface SaverIO {
  patch: (doc: ReportDoc, base: string | null) => Promise<{ status: number; updatedAt?: string | null }>
  /** The report as the server has it now (asked only after a "changed somewhere else" answer). */
  load: () => Promise<{ doc: unknown; base: string | null }>
  onState: (state: SaveState) => void
  /** Somebody else really did change the report. */
  onConflict: () => void
  persist: (draft: ReportDraft | null) => void
}

const stable = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

/** The same report, whatever order the database hands the keys back in. */
export const sameReportDoc = (a: unknown, b: unknown): boolean => stable(normalizeReportDoc(a)) === stable(normalizeReportDoc(b))

export function createReportSaver(io: SaverIO, initial: { doc: ReportDoc; base: string | null }, wait = { debounce: 1200, retry: 5000 }) {
  let latest = initial.doc
  let saved = initial.doc
  let base = initial.base
  let unsure: ReportDoc[] = []
  let running: Promise<void> | null = null
  let debounce: ReturnType<typeof setTimeout> | null = null
  let retry: ReturnType<typeof setTimeout> | null = null
  let alive = true

  const clear = () => {
    if (debounce) clearTimeout(debounce)
    if (retry) clearTimeout(retry)
    debounce = retry = null
  }
  const keep = () => io.persist({ baseDoc: saved, doc: latest, sent: unsure })

  const failed = () => {
    if (!alive) return
    io.onState('error')
    if (retry) clearTimeout(retry)
    retry = setTimeout(() => void flush(), wait.retry)
  }

  async function run() {
    while (alive && latest !== saved) {
      const sending = latest
      io.onState('saving')
      unsure = [...unsure.filter((d) => d !== sending), sending].slice(-5)
      keep()
      let res: { status: number; updatedAt?: string | null }
      try {
        res = await io.patch(sending, base)
      } catch {
        return failed()
      }
      if (res.status === 409) {
        let server: { doc: unknown; base: string | null }
        try {
          server = await io.load()
        } catch {
          return failed()
        }
        // Our own save whose reply was lost looks exactly like "changed somewhere else": the content says which it is.
        const ours = [latest, ...[...unsure].reverse()].find((d) => sameReportDoc(server.doc, d))
        if (!ours) {
          alive = false
          clear()
          keep() // the reloaded page merges these words into theirs
          return io.onConflict()
        }
        base = server.base
        saved = ours
        unsure = []
        continue
      }
      if (res.status < 200 || res.status > 299 || !res.updatedAt) return failed()
      base = res.updatedAt
      saved = sending
      unsure = []
    }
    if (alive && latest === saved) {
      io.persist(null)
      io.onState('saved')
    }
  }

  function flush(): Promise<void> {
    if (!running) running = run().finally(() => { running = null })
    return running
  }

  return {
    change(doc: ReportDoc) {
      latest = doc
      keep()
      if (!alive) return
      io.onState('saving') // honest from the first keystroke, not from the debounce firing
      clear()
      debounce = setTimeout(() => void flush(), wait.debounce)
    },
    flush,
    /** A change the server has already made to the saved report: carried here so a later save does not undo it. */
    absorb(fn: (doc: ReportDoc) => ReportDoc): ReportDoc {
      const wasSaved = latest === saved
      latest = fn(latest)
      saved = wasSaved ? latest : fn(saved)
      return latest
    },
    /** The saved version that holds exactly this doc; null = the server does not have it yet. */
    savedVersion: (doc: ReportDoc) => (saved === doc ? base : null),
    start() { alive = true },
    stop() { alive = false; clear() },
  }
}

/** Words of this person that could not be put back because somebody else changed the same thing: shown to copy. */
export interface KeptWords {
  label: string
  words: string
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const hasIds = (v: unknown): v is (Obj & { id: string })[] => Array.isArray(v) && v.every((x) => isObj(x) && typeof x.id === 'string')
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')

/** What to call lost words; null = not words a person typed. */
function wordsLabel(path: string[]): string | null {
  const [top] = path
  const key = path[path.length - 1]
  if (['rotations', 'takenAt', 'flags', 'addedAfterPdf', 'starred', 'layout'].includes(top) || key === 'id' || key === 'heroPhotoId') return null
  if (top === 'captions') return 'Words on a photo'
  if (top === 'summary') return 'Summary page'
  if (top === 'cover') return 'Cover page'
  return 'Report'
}

/** Three-way: what only one side changed is taken; where both changed the same thing theirs stays and my words are listed. */
function merge(base: unknown, mine: unknown, theirs: unknown, path: string[], kept: KeptWords[]): unknown {
  if (stable(mine) === stable(base)) return theirs
  if (stable(theirs) === stable(base) || stable(mine) === stable(theirs)) return mine
  if (isObj(mine) && isObj(theirs)) {
    const b = isObj(base) ? base : {}
    const out: Obj = {}
    for (const k of Array.from(new Set([...Object.keys(theirs), ...Object.keys(mine)]))) {
      const v = merge(b[k], mine[k], theirs[k], [...path, k], kept)
      if (v !== undefined) out[k] = v
    }
    return out
  }
  if (hasIds(mine) && hasIds(theirs)) {
    const by = (list: unknown) => new Map((hasIds(list) ? list : []).map((x) => [x.id, x]))
    const [b, m, t] = [by(base), by(mine), by(theirs)]
    return Array.from(new Set([...Array.from(t.keys()), ...Array.from(m.keys())]))
      .map((id) => merge(b.get(id), m.get(id), t.get(id), path, kept))
      .filter((v) => v !== undefined)
  }
  if (isStrings(mine) && isStrings(theirs)) {
    const b = isStrings(base) ? base : []
    return [...theirs.filter((x) => mine.includes(x) || !b.includes(x)), ...mine.filter((x) => !b.includes(x) && !theirs.includes(x))]
  }
  const keep = (value: unknown, before: unknown, at: string[]) => {
    const label = wordsLabel(at)
    if (label && typeof value === 'string' && value.trim() && value !== before) kept.push({ label, words: value })
  }
  if (isObj(mine) && theirs === undefined) for (const [k, v] of Object.entries(mine)) keep(v, isObj(base) ? base[k] : undefined, [...path, k])
  else keep(mine, base, path)
  return theirs
}

/** photoId -> side id, or '' for "To sort". */
function places(doc: ReportDoc): Map<string, string> {
  const m = new Map<string, string>()
  for (const id of doc.unsorted) m.set(id, '')
  for (const s of doc.sections) for (const id of s.photoIds) m.set(id, s.id)
  return m
}

/**
 * What a draft kept on the phone adds to the report as it is now. Nothing of the other person's is written over, and nothing of
 * this person's is dropped unsaid: what they alone changed comes back, the rest is listed in `kept`. null = nothing to bring back.
 */
export function recoverDraft(current: ReportDoc, draft: ReportDraft | null, known: (photoId: string) => boolean): { doc: ReportDoc; kept: KeptWords[] } | null {
  if (!draft?.doc?.sections || !draft.baseDoc?.sections) return null
  const theirs = normalizeReportDoc(current)
  const mine = normalizeReportDoc(draft.doc)
  if (sameReportDoc(theirs, mine)) return null
  // A save of ours whose reply was lost: what the server holds is where our later typing started.
  const base = normalizeReportDoc(draft.sent?.find((d) => sameReportDoc(theirs, d)) ?? draft.baseDoc)

  const kept: KeptWords[] = []
  const bare = (d: ReportDoc) => ({ ...d, unsorted: [], sections: d.sections.map((s) => ({ ...s, photoIds: [] as string[] })) })
  const next = merge(bare(base), bare(mine), bare(theirs), [], kept) as ReportDoc

  const [b, m, t] = [places(base), places(mine), places(theirs)]
  const want = new Map<string, string>()
  for (const id of Array.from(new Set([...Array.from(t.keys()), ...Array.from(m.keys())]))) {
    const isNew = !b.has(id) && !t.has(id)
    // Photos upload before the report saves, so another screen may have filed one of mine under "To sort": that is not a choice of theirs.
    const myAdd = !b.has(id) && m.has(id) && !t.get(id)
    const place = myAdd || (m.get(id) !== b.get(id) && t.get(id) === b.get(id)) ? m.get(id) : t.get(id)
    if (place === undefined || (isNew && !known(id))) continue
    want.set(id, next.sections.some((s) => s.id === place) ? place : '')
  }
  const listOf = (d: ReportDoc, side: string) => (side ? (d.sections.find((s) => s.id === side)?.photoIds ?? []) : d.unsorted)
  const fill = (side: string) => {
    const members = Array.from(want.keys()).filter((id) => want.get(id) === side)
    // the order of whoever re-ordered this list
    const lead = stable(listOf(theirs, side)) === stable(listOf(base, side)) ? listOf(mine, side) : listOf(theirs, side)
    return [...lead.filter((id) => members.includes(id)), ...members.filter((id) => !lead.includes(id))]
  }
  next.sections = next.sections.map((s) => ({ ...s, photoIds: fill(s.id) }))
  next.unsorted = fill('')

  return sameReportDoc(next, theirs) && !kept.length ? null : { doc: next, kept }
}

/* Drafts belong to one person, one report and one tab, so nobody reads or clears anybody else's. */
const DRAFT = 'arx-report-draft:'
export const draftPrefix = (userId: string, reportId: string) => `${DRAFT}${userId}:${reportId}:`

const keysStarting = (prefix: string): string[] => {
  try {
    return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '').filter((k) => k.startsWith(prefix))
  } catch {
    return []
  }
}
const read = <T>(key: string): T | null => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null
  } catch {
    return null
  }
}
const write = (key: string, value: unknown): void => {
  try {
    if (value) localStorage.setItem(key, JSON.stringify(value))
    else localStorage.removeItem(key)
  } catch {
    // storage full or blocked: the words are still on screen and still being saved
  }
}

export const readDrafts = (userId: string, reportId: string): { key: string; draft: ReportDraft | null }[] =>
  keysStarting(draftPrefix(userId, reportId)).map((key) => ({ key, draft: read<ReportDraft>(key) }))
export const writeDraft = (key: string, draft: ReportDraft | null): void => write(key, draft)

/** Reports with changes of this person's still only on this phone (the sign-out warning). */
export const unsentReportCount = (userId: string): number => new Set(keysStarting(`${DRAFT}${userId}:`).map((k) => k.slice(0, k.lastIndexOf(':')))).size

// roofing-ok: a storage key, never shown
const keptKey = (userId: string, reportId: string) => `arx-report-kept:${userId}:${reportId}`
export const readKept = (userId: string, reportId: string): KeptWords[] => read<KeptWords[]>(keptKey(userId, reportId)) ?? []
export const writeKept = (userId: string, reportId: string, kept: KeptWords[]): void => write(keptKey(userId, reportId), kept.length ? kept : null)
