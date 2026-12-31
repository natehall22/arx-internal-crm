/**
 * The report builder's one save path. Rules: the latest words are always saved (a change made while a save is in flight is sent right
 * after it); "saved" is only said when the server has the latest words; a lost reply is recognised by comparing content, never by
 * reloading over what the person typed; and unsaved words are kept on the phone (the draft) until the server has them.
 */
import { normalizeReportDoc, type ReportDoc } from './types'

export type SaveState = 'saved' | 'saving' | 'error'

export interface ReportDraft {
  /** The saved version the typing started from. */
  base: string | null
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

const sameInstant = (a: string | null, b: string | null) => (a && b ? Date.parse(a) === Date.parse(b) : a === b)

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
  const keep = () => io.persist({ base, doc: latest, sent: unsure })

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
          io.persist(null)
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
    /** The saved version that holds exactly this doc; null = the server does not have it yet. */
    savedVersion: (doc: ReportDoc) => (saved === doc ? base : null),
    start() { alive = true },
    stop() { alive = false; clear() },
  }
}

/**
 * What the phone's kept words mean for the report just loaded. Nobody else saved since (or what the server holds is our own unanswered
 * save) = the draft is the report. Somebody did = theirs stays, and only photos it has never heard of keep their side and words.
 * null = nothing to bring back.
 */
export function recoverDraft(server: { doc: ReportDoc; base: string | null }, draft: ReportDraft | null, known: (photoId: string) => boolean): ReportDoc | null {
  if (!draft?.doc?.sections || sameReportDoc(server.doc, draft.doc)) return null
  if (sameInstant(draft.base, server.base) || draft.sent?.some((d) => sameReportDoc(server.doc, d))) return normalizeReportDoc(draft.doc)

  const theirs = server.doc
  const held = new Set([...theirs.sections.flatMap((s) => s.photoIds), ...theirs.unsorted])
  const next: ReportDoc = {
    ...theirs,
    sections: theirs.sections.map((s) => ({ ...s, photoIds: [...s.photoIds] })),
    captions: { ...theirs.captions },
    rotations: { ...theirs.rotations },
    takenAt: { ...theirs.takenAt },
    unsorted: [...theirs.unsorted],
  }
  let brought = 0
  const bring = (id: string, to: string[]) => {
    if (held.has(id) || !known(id)) return
    held.add(id)
    to.push(id)
    brought++
    if (draft.doc.captions?.[id]) next.captions[id] = draft.doc.captions[id]
    if (draft.doc.rotations?.[id]) next.rotations[id] = draft.doc.rotations[id]
    if (draft.doc.takenAt?.[id]) next.takenAt![id] = draft.doc.takenAt[id]
  }
  for (const s of draft.doc.sections) {
    const to = next.sections.find((x) => x.id === s.id)?.photoIds ?? next.unsorted
    for (const id of s.photoIds) bring(id, to)
  }
  for (const id of draft.doc.unsorted ?? []) bring(id, next.unsorted)
  return brought ? next : null
}

const draftKey = (reportId: string) => `arx-report-draft:${reportId}`

export function readDraft(reportId: string): ReportDraft | null {
  try {
    return JSON.parse(localStorage.getItem(draftKey(reportId)) ?? 'null') as ReportDraft | null
  } catch {
    return null
  }
}

export function writeDraft(reportId: string, draft: ReportDraft | null): void {
  try {
    if (draft) localStorage.setItem(draftKey(reportId), JSON.stringify(draft))
    else localStorage.removeItem(draftKey(reportId))
  } catch {
    // storage full or blocked: the words are still on screen and still being saved
  }
}
