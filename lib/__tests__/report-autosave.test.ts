/** Roof report: typed words are never lost while the screen says "Saved", and a lost reply never reloads over them. */
import { createReportSaver, recoverDraft, type ReportDraft, type SaveState } from '@/lib/inspection-report/autosave'
import { normalizeReportDoc, seedReportDoc, type ReportDoc } from '@/lib/inspection-report/types'

const start = seedReportDoc()
const typed = (words: string, from: ReportDoc = start): ReportDoc => ({ ...from, cover: { ...from.cover, note: words } })
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

/** A server like the route: keeps a doc and its version, refuses a stale one. `mode` breaks the next call. */
function server() {
  const s = { doc: start as unknown, v: 0, calls: 0, mode: 'ok' as 'ok' | 'offline' | 'reply lost' | 'hold', release: () => {} }
  const base = () => `2026-12-31T00:00:0${s.v}.000Z`
  const states: SaveState[] = []
  const drafts: (ReportDraft | null)[] = []
  const onConflict = jest.fn()
  const saver = createReportSaver(
    {
      patch: async (doc, from) => {
        s.calls++
        const mode = s.mode
        s.mode = 'ok'
        if (mode === 'offline') throw new Error('offline')
        if (mode === 'hold') await new Promise<void>((r) => { s.release = r })
        if (from !== base()) return { status: 409 }
        s.doc = JSON.parse(JSON.stringify(doc))
        s.v++
        if (mode === 'reply lost') throw new Error('reply lost')
        return { status: 200, updatedAt: base() }
      },
      load: async () => ({ doc: s.doc, base: base() }),
      onState: (x) => states.push(x),
      onConflict,
      persist: (d) => drafts.push(d),
    },
    { doc: start, base: base() }
  )
  const note = () => (s.doc as ReportDoc).cover.note
  return { s, saver, states, drafts, onConflict, note }
}

afterEach(() => jest.useRealTimers())

it('a change typed while a save is in flight is saved right after it, and "saved" comes only then', async () => {
  const t = server()
  t.s.mode = 'hold'
  t.saver.change(typed('one'))
  const first = t.saver.flush()
  t.saver.change(typed('one two'))
  const second = t.saver.flush() // the debounce firing mid-save
  t.s.release()
  await Promise.all([first, second])
  expect(t.note()).toBe('one two')
  expect(t.states.filter((x) => x === 'saved')).toHaveLength(1)
  expect(t.states[t.states.length - 1]).toBe('saved')
  expect(t.drafts[t.drafts.length - 1]).toBeNull()
})

it('a lost reply is recognised by its content: no reload, and what was typed since is saved', async () => {
  const t = server()
  t.s.mode = 'reply lost'
  t.saver.change(typed('one'))
  await t.saver.flush()
  expect(t.states[t.states.length - 1]).toBe('error')
  t.saver.change(typed('one two'))
  await t.saver.flush()
  expect(t.onConflict).not.toHaveBeenCalled()
  expect(t.note()).toBe('one two')
  expect(t.states[t.states.length - 1]).toBe('saved')
  t.saver.stop()
})

it('offline keeps the words on the phone and retries until the signal is back', async () => {
  jest.useFakeTimers()
  const t = server()
  t.s.mode = 'offline'
  t.saver.change(typed('on the roof'))
  jest.advanceTimersByTime(1200)
  await settle()
  expect(t.states).not.toContain('saved')
  expect(t.drafts[t.drafts.length - 1]?.doc.cover.note).toBe('on the roof')
  jest.advanceTimersByTime(5000)
  await settle()
  expect(t.note()).toBe('on the roof')
  expect(t.states[t.states.length - 1]).toBe('saved')
})

it('a real change from somewhere else still reloads', async () => {
  const t = server()
  t.s.doc = typed('theirs')
  t.s.v = 5
  t.saver.change(typed('mine'))
  await t.saver.flush()
  expect(t.onConflict).toHaveBeenCalledTimes(1)
  expect(t.note()).toBe('theirs')
})

describe('words kept on the phone, after the tab closed', () => {
  const sid = start.sections[1].id
  const offline: ReportDoc = {
    ...start,
    sections: start.sections.map((s) => (s.id === sid ? { ...s, photoIds: ['p1'] } : s)),
    captions: { p1: 'Front slope' },
    takenAt: { p1: '2026-12-31T10:00:00' },
  }
  const draft: ReportDraft = { base: 'A', doc: offline, sent: [] }
  const has = () => true

  it('nobody saved since: the whole draft comes back (side and caption)', () => {
    expect(recoverDraft({ doc: start, base: 'A' }, draft, has)?.captions.p1).toBe('Front slope')
  })

  it('somebody did: theirs stays, and the photo they never saw keeps its side and caption', () => {
    const got = recoverDraft({ doc: typed('theirs'), base: 'B' }, draft, has)!
    expect(got.cover.note).toBe('theirs')
    expect(got.sections[1].photoIds).toEqual(['p1'])
    expect(got.captions.p1).toBe('Front slope')
    expect(got.takenAt?.p1).toBe('2026-12-31T10:00:00')
  })

  it('a photo that is gone is not brought back, and no draft means nothing to do', () => {
    expect(recoverDraft({ doc: typed('theirs'), base: 'B' }, draft, () => false)).toBeNull()
    expect(recoverDraft({ doc: start, base: 'A' }, null, has)).toBeNull()
    expect(recoverDraft({ doc: normalizeReportDoc(offline), base: 'B' }, draft, has)).toBeNull()
  })
})
