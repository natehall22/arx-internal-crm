/** @jest-environment node */
import { currentStageSection, parseOpenParam, resolveOpen, savedSections, sectionTabs, toggleSection } from '@/lib/customer-file/sections'
import type { StageStep } from '@/lib/customer-file/stage'

const allowed = ['overview', 'sales', 'job', 'money', 'files'] as const
const A = [...allowed]

describe('sections', () => {
  it('notes is never a section', () => expect(sectionTabs(['overview', 'sales', 'notes'])).toEqual(['overview', 'sales']))
  it('parses ?open= and drops junk', () => {
    expect(parseOpenParam('job, money,bogus,notes')).toEqual(['job', 'money'])
    expect(parseOpenParam(undefined)).toBeNull()
    expect(parseOpenParam('')).toEqual([])
  })
  it('saved prefs must be a list of section names', () => {
    expect(savedSections({ fileSections: ['job', 'x', 'notes'] })).toEqual(['job'])
    expect(savedSections({ fileSections: 'job' })).toBeNull()
    expect(savedSections(null)).toBeNull()
  })
  it('default = only the current stage section', () => expect(resolveOpen({ allowed: A, urlOpen: null, saved: null, focus: null, current: 'job' })).toEqual(['job']))
  it('saved beats the default, the URL beats saved', () => {
    expect(resolveOpen({ allowed: A, urlOpen: null, saved: ['sales', 'files'], focus: null, current: 'job' })).toEqual(['sales', 'files'])
    expect(resolveOpen({ allowed: A, urlOpen: ['money'], saved: ['sales'], focus: null, current: 'job' })).toEqual(['money'])
    expect(resolveOpen({ allowed: A, urlOpen: [], saved: ['sales'], focus: null, current: 'job' })).toEqual([])
  })
  it('an old tab URL opens its own section; a section the viewer may not open never opens', () => {
    expect(resolveOpen({ allowed: A, urlOpen: null, saved: ['sales'], focus: 'job', current: 'sales' })).toEqual(['sales', 'job'])
    expect(resolveOpen({ allowed: ['overview', 'sales'], urlOpen: ['money', 'sales'], saved: null, focus: 'money', current: 'sales' })).toEqual(['sales'])
  })
  it('toggle', () => {
    expect(toggleSection(['job'], 'money')).toEqual(['job', 'money'])
    expect(toggleSection(['job', 'money'], 'job')).toEqual(['money'])
  })
  it('current stage section', () => {
    const s = (state: StageStep['state'], tab: StageStep['tab']): StageStep => ({ key: tab, label: tab, tab, state })
    expect(currentStageSection([s('done', 'sales'), s('current', 'job'), s('todo', 'money')], 'overview')).toBe('job')
    expect(currentStageSection([s('done', 'sales')], 'overview')).toBe('overview')
  })
})
