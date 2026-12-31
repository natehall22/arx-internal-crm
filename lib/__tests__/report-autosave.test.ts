/** Roof report: typed words are never lost while the screen says "Saved", and a lost reply never reloads over them. */
import { createReportSaver, sameReportDoc, draftPrefix, readDrafts, recoverDraft, type ReportDraft, type SaveState, unsentReportCount, writeDraft } from '@/lib/inspection-report/autosave'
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

it('a real change from somewhere else keeps the draft for the reloaded page', async () => {
  const t = server()
  t.s.doc = typed('theirs')
  t.s.v = 5
  t.saver.change(typed('mine'))
  await t.saver.flush()
  expect(t.drafts[t.drafts.length - 1]).toMatchObject({ doc: { cover: { note: 'mine' } }, baseDoc: { cover: { note: start.cover.note } } })
})

describe('words kept on the phone, after the tab closed or the report changed elsewhere', () => {
  const side = (doc: ReportDoc, i: number, photoIds: string[]): ReportDoc => ({ ...doc, sections: doc.sections.map((s, k) => (k === i ? { ...s, photoIds } : s)) })
  const has = () => true
  // saved: 40 photos waiting to be sorted; offline the rep sorted and captioned them; the office edited the cover
  const ids = Array.from({ length: 40 }, (_, i) => `p${i}`)
  const saved: ReportDoc = { ...start, unsorted: ids }
  const mine: ReportDoc = { ...side(side(saved, 1, ids.slice(0, 20)), 2, ids.slice(20)), unsorted: [], captions: { p3: 'Front slope' } }
  const office: ReportDoc = { ...saved, cover: { ...saved.cover, title: 'OFFICE TITLE' } }
  const draft: ReportDraft = { baseDoc: saved, doc: mine, sent: [] }

  it('nobody saved since: the whole draft comes back', () => {
    const got = recoverDraft(saved, draft, has)!
    expect(got.kept).toEqual([])
    expect(sameReportDoc(got.doc, mine)).toBe(true)
  })

  it('the office edited the cover: the sorting and words of uploaded photos survive beside their edit', () => {
    const got = recoverDraft(office, draft, has)!
    expect(got.doc.cover.title).toBe('OFFICE TITLE')
    expect(got.doc.sections[1].photoIds).toEqual(ids.slice(0, 20))
    expect(got.doc.sections[2].photoIds).toEqual(ids.slice(20))
    expect(got.doc.unsorted).toEqual([])
    expect(got.doc.captions.p3).toBe('Front slope')
    expect(got.kept).toEqual([])
  })

  it('both changed the same words: theirs stays and mine are listed to copy', () => {
    const got = recoverDraft({ ...office, captions: { p3: 'Office words' } }, draft, has)!
    expect(got.doc.captions.p3).toBe('Office words')
    expect(got.kept).toEqual([{ label: 'Words on a photo', words: 'Front slope' }])
    expect(got.doc.sections[1].photoIds).toHaveLength(20)
  })

  it('a photo both moved stays where they put it; a new photo that is gone is not brought back; no draft, nothing', () => {
    expect(recoverDraft(side({ ...saved, unsorted: ids.slice(1) }, 3, ['p0']), draft, has)!.doc.sections[3].photoIds).toEqual(['p0'])
    const added: ReportDraft = { baseDoc: start, doc: side(start, 1, ['new']), sent: [] }
    expect(recoverDraft(start, added, () => false)).toBeNull()
    expect(recoverDraft(start, null, has)).toBeNull()
    expect(recoverDraft(normalizeReportDoc(mine), draft, has)).toBeNull()
  })

  it('my new photo that another screen filed under "To sort" before my save landed goes to my side', () => {
    const got = recoverDraft({ ...start, unsorted: ['new'] }, { baseDoc: start, doc: side(start, 1, ['new']), sent: [] }, has)!
    expect(got.doc.sections[1].photoIds).toEqual(['new'])
    expect(got.doc.unsorted).toEqual([])
  })

  it('a save of ours whose reply was lost is where later typing started', () => {
    const later = typed('one two')
    const got = recoverDraft(typed('one'), { baseDoc: start, doc: later, sent: [typed('one')] }, has)!
    expect(got.doc.cover.note).toBe('one two')
    expect(got.kept).toEqual([])
  })
})

it('each person and tab has its own draft, counted per report for the sign-out warning', () => {
  localStorage.clear()
  const d: ReportDraft = { baseDoc: start, doc: typed('x'), sent: [] }
  writeDraft(`${draftPrefix('ana', 'r1')}tab1`, d)
  writeDraft(`${draftPrefix('ana', 'r1')}tab2`, d)
  expect(readDrafts('ben', 'r1')).toEqual([])
  expect(unsentReportCount('ana')).toBe(1)
  expect(unsentReportCount('ben')).toBe(0)
  writeDraft(`${draftPrefix('ana', 'r1')}tab2`, null)
  expect(readDrafts('ana', 'r1').map((x) => x.key)).toEqual(['arx-report-draft:ana:r1:tab1'])
})
