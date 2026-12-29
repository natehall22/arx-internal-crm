import { readFileSync } from 'fs'
import { join } from 'path'

import { tabsNeedingAttention, jobNextStep, jobTabFromAddress, JOB_ANCHOR_TABS, JOB_FIX_TABS, JOB_TABS, JOB_TAB_LABELS, type JobStateInput } from '@/lib/job-tabs'

const base: JobStateInput = {
  jobStatus: 'in_progress', materialsKey: 'received', trades: [{ status: 'scheduled', scheduled_date: '2026-10-28', install_days: 1 }],
  todayYmd: '2026-10-25', balanceOwedCents: 0,
}

describe('the tab an address opens', () => {
  it('nothing named: nothing (the page then opens Overview, the first tab)', () => {
    expect(JOB_TABS[0]).toBe('overview')
    expect(jobTabFromAddress('', '')).toBeNull()
    expect(jobTabFromAddress('?tab=bogus', '#nope')).toBeNull()
  })
  it('?fix= wins over #anchor, which wins over ?tab=', () => {
    expect(jobTabFromAddress('?tab=files', '')).toBe('files')
    expect(jobTabFromAddress('?tab=files', '#job-trades')).toBe('crews')
    expect(jobTabFromAddress('?tab=files&fix=completed_no_costs', '#job-trades')).toBe('money')
    expect(jobTabFromAddress('?fix=claim:abc', '')).toBe('money')
  })
  it('every "Fix it" spot on the job page is on the tab the map names', () => {
    const lines = readFileSync(join(process.cwd(), 'app/ops/jobs/[id]/JobDetailClient.tsx'), 'utf8').split('\n')
    const keys: string[] = []
    lines.forEach((line, i) => {
      for (const k of line.match(/data-fix="([^"]+)"/)?.[1].split(' ') ?? []) {
        // The header's own spots need no tab.
        if (k === 'crews_done_job_open' || k === 'paid_not_marked_collected') continue
        keys.push(k)
        const tab = lines.slice(0, i + 1).reverse().map((l) => l.match(/<JobPanel tab="(\w+)"/)?.[1]).find(Boolean)
        expect(`${k}: ${JOB_FIX_TABS[k]}`).toBe(`${k}: ${tab}`)
      }
    })
    expect(keys.length).toBeGreaterThan(10)
  })
  it('every tab has a label and every anchor names a tab', () => {
    expect(Object.keys(JOB_TAB_LABELS)).toEqual([...JOB_TABS])
    for (const t of Object.values(JOB_ANCHOR_TABS)) expect(JOB_TABS).toContain(t)
  })
})

describe('the dots', () => {
  it('flags the tabs that need you', () => {
    expect(tabsNeedingAttention({ jobStatus: 'in_progress', materialsKey: 'not_ordered', trades: [{ status: 'scheduled', scheduled_date: '2026-10-01', install_days: 1 }], todayYmd: '2026-10-25', balanceOwedCents: null })).toEqual(['materials', 'crews'])
  })
})


describe('the one NEXT box on the job page', () => {
  const i = { ...base, allowed: [...JOB_TABS] as typeof JOB_TABS[number][] }
  it('says the same thing the default tab / attention dots point at', () => {
    expect(jobNextStep({ ...i, materialsKey: 'not_ordered' })).toMatchObject({ text: 'Order materials', tab: 'materials' })
    expect(jobNextStep({ ...i, trades: [{ status: 'scheduled', scheduled_date: '2026-10-20', install_days: 1 }] }).tab).toBe('crews')
    expect(jobNextStep({ ...i, jobStatus: 'sold', materialsKey: 'received', trades: [] })).toMatchObject({ text: 'Schedule the crew', tab: 'crews' })
    expect(jobNextStep({ ...i, jobStatus: 'complete', balanceOwedCents: 5000, trades: [] })).toMatchObject({ text: 'Collect the balance', tab: 'money' })
    expect(jobNextStep({ ...i, jobStatus: 'complete', balanceOwedCents: 0, trades: [] }).text).toBe('Paid in full: close it out')
  })
  it('never names money to someone who may not see it', () => {
    const r = jobNextStep({ ...i, jobStatus: 'complete', balanceOwedCents: null, allowed: ['crews', 'materials', 'notes', 'files'], trades: [] })
    expect(r.tab).toBeNull()
    expect(r.text).not.toMatch(/\$|balance/i)
  })
  it('cancelled, collected and on hold have no action chasing the crew or materials', () => {
    for (const jobStatus of ['cancelled', 'collected', 'on_hold']) expect(jobNextStep({ ...i, jobStatus, materialsKey: 'not_ordered' }).tab).toBeNull()
  })
})
