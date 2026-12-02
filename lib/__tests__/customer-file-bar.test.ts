import { fileBar } from '@/lib/customer-file/bar'
import type { FileTab } from '@/lib/customer-file/access'

const ctx = (tabs: FileTab[], next: { label: string; tab: FileTab } | null) => ({ tabs, next }) as Parameters<typeof fileBar>[0]

describe('file bottom bar: one condition for the bar and the page padding', () => {
  it('notes access alone shows the bar (phone Notes button)', () => {
    expect(fileBar(ctx(['overview', 'notes'], null))).toMatchObject({ notes: true, next: null, show: true })
  })
  it('a next step alone shows the bar', () => {
    expect(fileBar(ctx(['overview', 'job'], { label: 'Mark installed', tab: 'job' }))).toMatchObject({ notes: false, show: true })
  })
  it('a next step in a tab the person cannot open is not a next step', () => {
    expect(fileBar(ctx(['overview'], { label: 'Collect payment', tab: 'money' }))).toMatchObject({ next: null, show: false })
  })
  it('neither = no bar and no padding', () => {
    expect(fileBar(ctx(['overview'], null)).show).toBe(false)
  })
})
