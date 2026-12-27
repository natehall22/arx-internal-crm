/**
 * Job checklists (lib/job-checklist.ts): a job starts from its trades' templates, ticks carry who / when, a photo item needs its photo,
 * a sign-off item is ticked only by the signature, "Mark done" is locked until every item is checked off, and the phone's waiting taps show.
 */
import {
  addJobChecklistItem,
  checklistBlocker,
  checklistKeyOfPhotoTag,
  checklistPhotoTag,
  cleanTemplateItems,
  jobChecklistOf,
  jobChecklistStart,
  readChecklistTemplates,
  signChecklistItem,
  tapJobChecklist,
} from '@/lib/job-checklist'
import { readChecklist } from '@/lib/visit-checklist'
import { applyJobChecklistOverlay, crewDayOverlay } from '@/lib/crew-offline'

const TEMPLATES = readChecklistTemplates({
  grading: [{ label: 'Before photos', kind: 'photo' }, { label: 'Confirm elevations' }, 'Final grade done', { label: 'Super sign-off', kind: 'signoff' }],
  sod: [{ label: 'Sod laid' }, { label: 'final grade DONE' }],
  broken: 'not a list',
})
const AT = '2026-12-22T19:14:00.000Z'
const crew = { by: 'Green Team', at: AT, hasPhoto: false, office: false }

describe('templates → a job checklist', () => {
  it('a job starts from the templates of its trades, in trade order, each item once (any case)', () => {
    const start = jobChecklistStart(TEMPLATES, ['grading', 'sod'])
    expect(start.map((c) => c.label)).toEqual(['Before photos', 'Confirm elevations', 'Final grade done', 'Super sign-off', 'Sod laid'])
    expect(start.every((c) => !c.done)).toBe(true)
    expect(start[0].kind).toBe('photo')
    expect(start[1].kind).toBeUndefined()
    expect(TEMPLATES.broken).toBeUndefined()
  })
  it('until someone changes it the job shows its start; once stored, the stored list is the truth (a template edit never changes it)', () => {
    const start = jobChecklistStart(TEMPLATES, ['grading'])
    expect(jobChecklistOf(null, start)).toEqual({ items: start, started: false })
    const stored = [{ label: 'Only this', done: true, by: 'Green Team', at: AT }]
    expect(jobChecklistOf(stored, start)).toEqual({ items: stored, started: true })
  })
  it('templates are cleaned: blanks and repeats dropped, kinds checked, long items refused', () => {
    expect(cleanTemplateItems(['  A ', 'a', '', { label: 'B', kind: 'photo' }])).toEqual({ ok: true, value: [{ label: 'A', kind: 'tick' }, { label: 'B', kind: 'photo' }] })
    expect(cleanTemplateItems([{ label: 'x', kind: 'nope' }]).ok).toBe(false)
    expect(cleanTemplateItems(['x'.repeat(61)]).ok).toBe(false)
  })
  it('a visit checklist still reads exactly { label, done } (no job fields appear)', () => {
    expect(readChecklist([{ label: 'Mow', done: true }, { label: 'Edge', done: false }])).toEqual([{ label: 'Mow', done: true }, { label: 'Edge', done: false }])
  })
})

describe('ticks, photos, sign-off and the lock', () => {
  const start = () => jobChecklistStart(TEMPLATES, ['grading'])

  it('a tick records who and when; an untick clears them; ticking what is ticked changes nothing (an offline replay)', () => {
    const r = tapJobChecklist(start(), 'confirm ELEVATIONS', true, crew)
    expect(r.ok && r.changed).toBe(true)
    if (!r.ok) return
    expect(r.item).toMatchObject({ label: 'Confirm elevations', done: true, by: 'Green Team', at: AT })
    const again = tapJobChecklist(r.value, 'Confirm elevations', true, crew)
    expect(again.ok && again.changed).toBe(false)
    const off = tapJobChecklist(r.value, 'Confirm elevations', false, crew)
    expect(off.ok && off.item).toEqual({ label: 'Confirm elevations', done: false })
  })
  it('a photo item never ticks without its photo', () => {
    expect(tapJobChecklist(start(), 'Before photos', true, crew)).toMatchObject({ ok: false, status: 409, error: 'Take the photo first' })
    expect(tapJobChecklist(start(), 'Before photos', true, { ...crew, hasPhoto: true }).ok).toBe(true)
  })
  it('a sign-off item is ticked only by the signature; only the office may undo it', () => {
    expect(tapJobChecklist(start(), 'Super sign-off', true, { ...crew, office: true })).toMatchObject({ ok: false, error: 'The super signs for this one' })
    const s = signChecklistItem(start(), 'Super sign-off', { name: 'Mark Ellis', at: AT, by: 'Green Team' })
    expect(s.ok && s.item).toMatchObject({ done: true, signoff: { name: 'Mark Ellis', at: AT }, by: 'Green Team' })
    if (!s.ok) return
    expect(signChecklistItem(s.value, 'Super sign-off', { name: 'Someone else', at: AT, by: 'x' })).toMatchObject({ ok: true, changed: false })
    expect(tapJobChecklist(s.value, 'Super sign-off', false, crew)).toMatchObject({ ok: false, status: 403 })
    expect(tapJobChecklist(s.value, 'Super sign-off', false, { ...crew, office: true }).ok).toBe(true)
    expect(signChecklistItem(start(), 'Confirm elevations', { name: 'M', at: AT, by: 'x' }).ok).toBe(false)
  })
  it('an item not on the list is refused (a tampered request)', () => {
    expect(tapJobChecklist(start(), 'Paint the house', true, crew).ok).toBe(false)
  })
  it('"Mark done" is locked until every item is checked off; no checklist = no lock', () => {
    let items = start()
    expect(checklistBlocker(items)).toBe('Finish the checklist first: Before photos, Confirm elevations, Final grade done, Super sign-off')
    for (const l of ['Confirm elevations', 'Final grade done']) {
      const r = tapJobChecklist(items, l, true, crew)
      if (r.ok) items = r.value
    }
    const p = tapJobChecklist(items, 'Before photos', true, { ...crew, hasPhoto: true })
    if (p.ok) items = p.value
    expect(checklistBlocker(items)).toBe('Finish the checklist first: Super sign-off')
    const s = signChecklistItem(items, 'Super sign-off', { name: 'Mark Ellis', at: AT, by: 'Green Team' })
    if (s.ok) items = s.value
    expect(checklistBlocker(items)).toBeNull()
    expect(checklistBlocker([])).toBeNull()
  })
  it('the office adds an item to one job; adding it again is a resend', () => {
    const r = addJobChecklistItem(start(), 'Ditch cleaned out', 'tick')
    expect(r.ok && r.value.at(-1)).toEqual({ label: 'Ditch cleaned out', done: false })
    if (!r.ok) return
    expect(addJobChecklistItem(r.value, 'ditch cleaned out', 'tick')).toMatchObject({ ok: true, changed: false })
    expect(addJobChecklistItem(r.value, '  ', 'tick').ok).toBe(false)
  })
  it('photo tags name their item and nothing else reads as one', () => {
    expect(checklistPhotoTag('Before Photos')).toBe('checklist:before photos')
    expect(checklistKeyOfPhotoTag('checklist:before photos')).toBe('before photos')
    expect(checklistKeyOfPhotoTag('final_front')).toBeNull()
    expect(checklistKeyOfPhotoTag('checklist:Before')).toBeNull()
  })
})

describe('offline: the phone shows its waiting taps', () => {
  const token = 'tok'
  const items = jobChecklistStart(TEMPLATES, ['grading'])
  it('a waiting tick, a waiting signature and a photo still on the phone all show as done (sends later)', () => {
    const ov = crewDayOverlay(
      [
        { id: 'a', endpoint: `/api/crew/day/${token}/jobs/j1/checklist`, body: { action: 'tick', label: 'Confirm elevations', done: true } },
        { id: 'b', endpoint: `/api/crew/day/${token}/jobs/j1/checklist`, body: { action: 'signoff', label: 'Super sign-off', name: 'Mark Ellis', signature: 'data:…' } },
        { id: 'c', endpoint: `/api/crew/day/other/jobs/j1/checklist`, body: { action: 'tick', label: 'Final grade done', done: true } },
      ],
      token
    )
    const shown = applyJobChecklistOverlay(items, ov.jobChecklist.j1, new Set(['before photos']))
    expect(shown.map((c) => [c.label, c.done, !!c.waiting])).toEqual([
      ['Before photos', true, true],
      ['Confirm elevations', true, true],
      ['Final grade done', false, false],
      ['Super sign-off', true, true],
    ])
    expect(shown[3].signedBy).toBe('Mark Ellis')
    expect(checklistBlocker(shown)).toBe('Finish the checklist first: Final grade done')
  })
})
