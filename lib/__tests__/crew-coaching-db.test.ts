/** @jest-environment node */
/** Crews on Team Coaching, read from the tables: two crews, several lots, clock-change days, cancelled and redone visits, another company. */
import { loadCrewCoaching } from '@/lib/crew-coaching-db'
import { loadJobLabor } from '@/lib/job-labor-db'
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { addCrew, addDay, emptySeed, ORG, OTHER, weekdays, type Seed, type Stop } from '@/lib/test-helpers/crew-company'

const NOW = new Date('2026-08-31T18:00:00Z')
const usual = (sqft: number) => 10 + (4 * sqft) / 1000
const lawns = (sqfts: number[], speed = 1, gap = 10): Stop[] => sqfts.map((sqft) => ({ sqft, min: Math.round(usual(sqft) * speed), gap }))
const MIX = [3000, 6000, 9000, 4000]

function monthOf(seed: Seed, crew: string, month: string, stops: Stop[], extra: { org?: string; days?: number; utcOffset?: number } = {}) {
  return weekdays(month, extra.days ?? 8).flatMap((day) => addDay(seed, { crew, day, stops, org: extra.org, utcOffset: extra.utcOffset ?? 4 }))
}
const load = async (seed: Seed, over: Partial<Parameters<typeof loadCrewCoaching>[2]> = {}) => {
  const fake = createFakeDb(seed, { maxRows: 1000 })
  const crews = seed.sub_contractors.filter((c) => c.org_id === ORG).map((c) => ({ id: String(c.id), name: String(c.company_name) }))
  return { fake, ...(await loadCrewCoaching(fake.client as never, ORG, { crews, only: null, leads: [], withMoney: true, addresses: true, ...over }, NOW)) }
}

function twoCrews() {
  const seed = emptySeed()
  addCrew(seed, 'one', 'Mowing crew 1')
  addCrew(seed, 'two', 'Mowing crew 2')
  addCrew(seed, 'six', 'Mowing crew 3')
  for (const m of ['2026-06', '2026-07', '2026-08']) {
    monthOf(seed, 'one', m, lawns(MIX))
    monthOf(seed, 'six', m, lawns(MIX))
    monthOf(seed, 'two', m, lawns(MIX, m === '2026-08' ? 1.5 : 1))
  }
  return seed
}

describe('crews read from the clock', () => {
  it('two crews, each judged by the other’s work; past 1,000 rows', async () => {
    const seed = twoCrews()
    expect(seed.time_entries.length).toBeGreaterThan(300)
    const { crews, fake } = await load(seed)
    expect(crews.map((c) => c.name)).toEqual(['Mowing crew 1', 'Mowing crew 3', 'Mowing crew 2'])
    expect(crews[2].pace.word).toBe('Behind pace')
    expect(crews[2].arrow).toBe('slower')
    expect(crews[2].basis).toContain('by your other crews')
    expect(crews[0].month).toMatchObject({ label: 'August', jobs: 32, jobsPerDay: 4 })
    expect(crews[0].noun).toBe('lawn')
    expect(fake.writes).toEqual([])
  })
  it('reads every page of the clock', async () => {
    const seed = emptySeed()
    addCrew(seed, 'one', 'Mowing crew 1')
    for (const m of ['2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08']) monthOf(seed, 'one', m, lawns([...MIX, ...MIX]), { days: 20 })
    expect(seed.time_entries.length).toBeGreaterThan(1500)
    const { crews } = await load(seed)
    expect(crews[0].chart.map((m) => m.jobs)).toEqual([160, 160, 160, 160, 160, 160])
  })
  it('a failed read is an error, never a 0', async () => {
    const fake = createFakeDb(twoCrews())
    const real = fake.client as unknown as { from: (t: string) => unknown }
    const client = { from: (t: string) => { if (t === 'time_entries') throw new Error('down'); return real.from(t) } }
    await expect(loadCrewCoaching(client as never, ORG, { crews: [{ id: 'one', name: 'x' }], only: null, leads: [], withMoney: true, addresses: true }, NOW)).rejects.toThrow('down')
  })
  it('a lead is shown only their crew, judged on the same yardstick', async () => {
    const all = await load(twoCrews())
    const mine = await load(twoCrews(), { only: ['two'], leads: ['two'] })
    expect(mine.crews).toHaveLength(1)
    expect(mine.crews[0].pace).toEqual(all.crews.find((c) => c.id === 'two')!.pace)
  })
  it('another company’s rows change nothing', async () => {
    const seed = twoCrews()
    const before = (await load(seed)).crews
    addCrew(seed, 'their', 'Their crew', OTHER)
    monthOf(seed, 'their', '2026-08', lawns(MIX, 0.2), { org: OTHER })
    expect((await load(seed)).crews).toEqual(before)
  })
  it('cancelled visits are not jobs; a go-back counts against the crew that did the original visit, never the one sent', async () => {
    const seed = twoCrews()
    const before = (await load(seed)).crews.find((c) => c.id === 'one')!
    const [day] = weekdays('2026-08', 1)
    const [id] = addDay(seed, { crew: 'one', day, stops: lawns([3000]), utcOffset: 4, startHour: 16 })
    seed.work_orders.find((w) => w.id === id)!.status = 'cancelled'
    const original = seed.work_orders.filter((w) => w.assigned_sub_id === 'one' && String(w.scheduled_date).startsWith('2026-08') && w.status === 'completed')[0]
    const goBack = (n: string, over: Record<string, unknown>) => ({ id: n, org_id: ORG, job_id: null, work_order_type: 'go_back', status: 'scheduled', assigned_sub_id: 'two', created_at: '2026-08-28T15:00:00Z', scheduled_date: '2026-08-28', property_id: null, service_plan_id: null, ...over })
    seed.work_orders.push(goBack('gb1', { property_id: original.property_id, service_plan_id: original.service_plan_id }), goBack('gb2', { property_id: original.property_id }))
    // No property and no job: nobody's.
    seed.work_orders.push(goBack('gb3', {}))
    const { crews } = await load(seed)
    const after = crews.find((c) => c.id === 'one')!
    expect(after.month.jobs).toBe(before.month.jobs)
    expect(after.returns).toMatch(/^Return visits in August: 2 /)
    expect(crews.find((c) => c.id === 'two')!.returns).toBeNull()
  })
  it.each([1, 2, 3])('a visit’s estimated hours are time on site: %i people read the same', async (people) => {
    const seed = emptySeed()
    addCrew(seed, 'one', 'Mowing crew 1')
    for (const day of weekdays('2026-08', 8)) addDay(seed, { crew: 'one', day, people, utcOffset: 4, stops: [{ sqft: null, min: 30 }, { sqft: null, min: 30 }] })
    for (const w of seed.work_orders) w.estimated_hours = 0.5
    const c = (await load(seed)).crews[0]
    expect(c.pace).toMatchObject({ word: 'On pace', time: '30 minutes a lawn. About 30 expected for this size.' })
    expect(c.basis).toBe('Expected time: the hours estimated on each visit.')
  })
  it('price book hours are used, and read, only for a viewer with reports:financials', async () => {
    const seed = emptySeed()
    addCrew(seed, 'one', 'Sod crew')
    seed.users.push({ id: 'u', org_id: ORG, full_name: 'Pat' })
    seed.pricebook_items.push({ id: 'sod', org_id: ORG, labor_hours_per_unit: 2 })
    weekdays('2026-08', 12).forEach((day, i) => {
      seed.production_jobs.push({ id: `job${i}`, org_id: ORG, status: 'complete', completed_at: `${day}T20:00:00Z`, job_type: 'sod', estimated_hours: null, property_id: null, address_text: `Lot ${i}` })
      seed.lot_work_lines.push({ id: `l${i}`, org_id: ORG, job_id: `job${i}`, item_id: 'sod', qty: 1, unit: 'pallet', removed_at: null, auto_kind: null })
      seed.time_entries.push({ id: `te${i}`, org_id: ORG, user_id: 'u', sub_id: 'one', work_order_id: null, production_job_id: `job${i}`, kind: 'work', started_at: `${day}T13:00:00Z`, ended_at: `${day}T15:00:00Z`, source: 'lead_tap', end_source: 'lead_tap', needs_review: false, removed_at: null })
    })
    const rich = await load(seed)
    expect(rich.crews[0].basis).toBe('Expected time: the price book’s labor hours per unit.')
    const plain = await load(seed, { withMoney: false })
    expect(plain.crews[0].pace).toMatchObject({ standing: null, time: null })
    expect(plain.crews[0].basis).toBeNull()
    expect(JSON.stringify(plain.crews)).not.toMatch(/price book/)
  })
  it('a house and a driveway on one plan is missing', async () => {
    const seed = emptySeed()
    addCrew(seed, 'one', 'Mowing crew 1')
    for (const day of weekdays('2026-08', 8)) addDay(seed, { crew: 'one', day, utcOffset: 4, stops: lawns([3000, 6000]) })
    for (const p of seed.service_plans) {
      Object.assign(p, { name: 'House and driveway wash', trade: 'soft_wash', pricing: { fields: [{ key: 'size', label: 'House size (sq ft)' }, { key: 'drive', label: 'Driveway size (sq ft)' }] }, pricing_inputs: { size: 2000, drive: 600 } })
    }
    for (const w of seed.work_orders) w.trade = 'soft_wash'
    const c = (await load(seed, { addresses: false })).crews[0]
    expect(c.needsSize).toMatchObject({ places: [] })
    expect(c.chart[5].size).toBe('Size not added')
  })
  it('a plan with one size answered uses it, whatever the word; the stop is not renamed by it', async () => {
    const seed = emptySeed()
    addCrew(seed, 'one', 'Mulch crew')
    for (const m of ['2026-06', '2026-07', '2026-08']) monthOf(seed, 'one', m, lawns(MIX))
    for (const p of seed.service_plans) Object.assign(p, { name: 'Mulch install', trade: 'mulch', template_id: 'mulch', pricing: { fields: [{ key: 'size', label: 'Bed size (sq ft)' }] } })
    for (const w of seed.work_orders) w.trade = 'mulch'
    const c = (await load(seed)).crews[0]
    expect(c.needsSize).toBeNull()
    expect(c.pace.word).toBe('On pace')
    expect(c.noun).toBe('job')
  })
  it('two sold items with the same quantity are one area; different quantities with no field are missing', async () => {
    const seed = emptySeed()
    addCrew(seed, 'one', 'Roof crew')
    seed.users.push({ id: 'u', org_id: ORG, full_name: 'Pat' })
    weekdays('2026-08', 12).forEach((day, i) => {
      seed.production_jobs.push({ id: `job${i}`, org_id: ORG, status: 'complete', completed_at: `${day}T20:00:00Z`, job_type: 'roofing', estimated_hours: 8, property_id: null, address_text: `${i} Elm` })
      for (const item of ['shingles', 'felt']) seed.lot_work_lines.push({ id: `${item}${i}`, org_id: ORG, job_id: `job${i}`, item_id: item, qty: 25, unit: 'square', removed_at: null, auto_kind: null })
      seed.time_entries.push({ id: `te${i}`, org_id: ORG, user_id: 'u', sub_id: 'one', work_order_id: null, production_job_id: `job${i}`, kind: 'work', started_at: `${day}T13:00:00Z`, ended_at: `${day}T21:00:00Z`, source: 'lead_tap', end_source: 'lead_tap', needs_review: false, removed_at: null })
    })
    expect((await load(seed)).crews[0].chart[5].size).toBe('Average size 25 squares')
    for (const l of seed.lot_work_lines) if (l.item_id === 'felt') l.qty = 12
    expect((await load(seed)).crews[0].chart[5].size).not.toContain('squares')
  })
  it.each([
    ['an undated order for another crew', { assigned_sub_id: 'two' }],
    ['an unassigned order', { assigned_sub_id: null }],
    ['an outside sub’s order', { assigned_sub_id: 'outside' }],
  ])('%s makes a job shared until it is complete', async (_name, over) => {
    const seed = emptySeed()
    addCrew(seed, 'one', 'A')
    addCrew(seed, 'two', 'B')
    seed.users.push({ id: 'u', org_id: ORG, full_name: 'Pat' })
    const day = '2026-08-03'
    seed.production_jobs.push({ id: 'j', org_id: ORG, status: 'in_progress', completed_at: null, job_type: 'sod', estimated_hours: 8, property_id: null, address_text: 'Lot' })
    seed.work_orders.push(
      { id: 'w1', org_id: ORG, job_id: 'j', trade: 'sod', status: 'completed', work_order_type: 'install', assigned_sub_id: 'one', scheduled_date: day, completed_at: `${day}T20:00:00Z`, created_at: `${day}T10:00:00Z` },
      { id: 'w2', org_id: ORG, job_id: 'j', trade: 'irrigation', status: 'pending', work_order_type: 'install', scheduled_date: null, completed_at: null, created_at: `${day}T10:00:00Z`, ...over }
    )
    seed.time_entries.push({ id: 'te', org_id: ORG, user_id: 'u', sub_id: 'one', work_order_id: 'w1', production_job_id: 'j', kind: 'work', started_at: `${day}T13:00:00Z`, ended_at: `${day}T17:00:00Z`, source: 'lead_tap', end_source: 'lead_tap', needs_review: false, removed_at: null })
    expect((await load(seed)).crews.find((c) => c.id === 'one')!.month.jobs).toBe(0)
  })
  /** Sod jobs of 4 hours each, two a day-month; `other` adds a second order on the jobs of the months it says. */
  function sodJobs(other?: { over: Record<string, unknown>; months?: string[]; clocks?: boolean }) {
    const seed = emptySeed()
    addCrew(seed, 'one', 'Sod crew')
    seed.users.push({ id: 'u', org_id: ORG, full_name: 'Pat' }, { id: 's', org_id: ORG, full_name: 'Sam' })
    for (const m of ['2026-07', '2026-08']) {
      weekdays(m, 12).forEach((day, i) => {
        const id = `${m}-${i}`
        seed.production_jobs.push({ id: `job${id}`, org_id: ORG, status: 'complete', completed_at: `${day}T20:00:00Z`, job_type: 'sod', estimated_hours: 4, property_id: null, address_text: `Lot ${id}` })
        seed.work_orders.push({ id: `wo${id}`, org_id: ORG, job_id: `job${id}`, trade: 'sod', status: 'completed', work_order_type: 'install', assigned_sub_id: 'one', scheduled_date: day, completed_at: `${day}T20:00:00Z`, created_at: `${day}T10:00:00Z` })
        const clock = (te: string, user: string, sub: string, wo: string) =>
          seed.time_entries.push({ id: te, org_id: ORG, user_id: user, sub_id: sub, work_order_id: wo, production_job_id: `job${id}`, kind: 'work', started_at: `${day}T13:00:00Z`, ended_at: `${day}T17:00:00Z`, source: 'lead_tap', end_source: 'lead_tap', needs_review: false, removed_at: null })
        clock(`te${id}`, 'u', 'one', `wo${id}`)
        if (other && (other.months ?? ['2026-07', '2026-08']).includes(m)) {
          seed.work_orders.push({ id: `x${id}`, org_id: ORG, job_id: `job${id}`, trade: 'sod', status: 'completed', work_order_type: 'install', assigned_sub_id: 'sub', scheduled_date: day, completed_at: `${day}T20:00:00Z`, created_at: `${day}T10:00:00Z`, ...other.over })
          if (other.clocks) clock(`ts${id}`, 's', 'sub', `x${id}`)
        }
      })
    }
    return seed
  }
  const sod = async (seed: Seed) => (await load(seed)).crews[0]
  const NOT_CLOCKED = 'another crew’s time isn’t clocked'
  it('a sub on August only, with no clock: those jobs are not judged, still counted in jobs a day', async () => {
    const c = await sod(sodJobs({ over: {}, months: ['2026-08'] }))
    expect(c.leftOut).toBe(`12 jobs left out in August: ${NOT_CLOCKED}.`)
    // August has nothing to judge, so the month with something is read.
    expect(c.pace.note).toContain('From July')
    expect(c.month).toMatchObject({ jobs: 12, jobsPerDay: 1 })
    expect(c.needsSize).toBeNull()
  })
  it.each([
    ['an outside sub', {}],
    ['a completed order with nobody assigned', { assigned_sub_id: null }],
  ])('%s on every job: nothing is judged or learned, and nothing about sizes is said', async (_n, over) => {
    const c = await sod(sodJobs({ over }))
    expect(c.pace.standing).toBeNull()
    expect(c.basis).toBeNull()
    expect(c.needsSize).toBeNull()
    expect(c.pace.note).not.toContain('Sizes are in')
    expect(c.leftOut).toBe(`12 jobs left out in August: ${NOT_CLOCKED}.`)
    expect(c.month.jobs).toBe(12)
    expect(c.box!.lines).toEqual(['Have the other crew clock in too, so this crew’s part can be judged.'])
  })
  it('an unassigned finished order that a different crew of ours clocked counts as clocked', async () => {
    const seed = sodJobs({ over: { assigned_sub_id: null }, clocks: true })
    addCrew(seed, 'sub', 'Second crew')
    const c = (await load(seed)).crews.find((x) => x.id === 'one')!
    expect(c.leftOut).toBeNull()
    expect(c.pace.standing).not.toBeNull()
  })
  it.each([
    ['a sub who did clock', { over: {}, clocks: true }],
    ['a cancelled sub order', { over: { status: 'cancelled' } }],
    ['an inspection order', { over: { work_order_type: 'inspection' } }],
    ['a second order for the same crew', { over: { assigned_sub_id: 'one' } }],
  ])('%s: the jobs are judged', async (_n, other) => {
    const c = await sod(sodJobs(other))
    expect(c.leftOut).toBeNull()
    expect(c.pace.standing).not.toBeNull()
  })
  it('a house size asked on a mowing plan gives way to the measured yard, else is used', async () => {
    const seed = emptySeed()
    addCrew(seed, 'one', 'Mowing crew 1')
    for (const m of ['2026-06', '2026-07', '2026-08']) monthOf(seed, 'one', m, lawns(MIX))
    for (const p of seed.service_plans) p.pricing = { fields: [{ key: 'size', label: 'House size (sq ft)' }] }
    expect((await load(seed)).crews[0].chart[5].size).toBeNull()
    expect((await load(seed)).crews[0].chart[3].size).toBe('Average size 5,500 sq ft')
    for (const p of seed.properties) seed.area_measurements.push({ id: `m${p.id}`, org_id: ORG, property_id: p.id, lawn_sqft: 8000, created_at: '2026-05-01T00:00:00Z' })
    expect((await load(seed)).crews[0].chart[3].size).toBe('Average size 8,000 sq ft')
  })
  it('a job two crews share is judged only once it is complete', async () => {
    const seed = emptySeed()
    addCrew(seed, 'one', 'A')
    addCrew(seed, 'two', 'B')
    seed.users.push({ id: 'u', org_id: ORG, full_name: 'Pat' })
    const day = '2026-08-03'
    seed.production_jobs.push({ id: 'j', org_id: ORG, status: 'in_progress', completed_at: null, job_type: 'sod', estimated_hours: 8, property_id: null, address_text: 'Lot' })
    seed.work_orders.push(
      { id: 'w1', org_id: ORG, job_id: 'j', trade: 'sod', status: 'completed', work_order_type: 'install', assigned_sub_id: 'one', scheduled_date: day, completed_at: `${day}T20:00:00Z`, created_at: `${day}T10:00:00Z` },
      { id: 'w2', org_id: ORG, job_id: 'j', trade: 'irrigation', status: 'scheduled', work_order_type: 'install', assigned_sub_id: 'two', scheduled_date: '2026-08-05', completed_at: null, created_at: `${day}T10:00:00Z` }
    )
    seed.time_entries.push({ id: 'te', org_id: ORG, user_id: 'u', sub_id: 'one', work_order_id: 'w1', production_job_id: 'j', kind: 'work', started_at: `${day}T13:00:00Z`, ended_at: `${day}T17:00:00Z`, source: 'lead_tap', end_source: 'lead_tap', needs_review: false, removed_at: null })
    expect((await load(seed)).crews.find((c) => c.id === 'one')!.month.jobs).toBe(0)
    seed.production_jobs[0].status = 'complete'
    expect((await load(seed)).crews.find((c) => c.id === 'one')!.month.jobs).toBe(1)
  })
  it('today is in no per-day figure', async () => {
    const seed = twoCrews()
    const before = (await load(seed)).crews.find((c) => c.id === 'one')!.month
    addDay(seed, { crew: 'one', day: '2026-08-31', stops: lawns([3000]), utcOffset: 4 })
    const after = (await load(seed)).crews.find((c) => c.id === 'one')!.month
    expect([after.jobs, after.jobsPerDay, after.timeOnJobs]).toEqual([before.jobs, before.jobsPerDay, before.timeOnJobs])
  })
  it('forgotten, flagged, running and unclocked visits are left out and counted', async () => {
    const seed = twoCrews()
    const days = weekdays('2026-08', 8)
    const entriesOf = (i: number) => seed.time_entries.filter((e) => e.sub_id === 'one' && String(e.started_at).startsWith(days[i]))
    entriesOf(0)[0].end_source = 'auto_closed'
    entriesOf(1)[0].needs_review = true
    entriesOf(2)[0].ended_at = null
    const gone = entriesOf(3)[0].work_order_id
    seed.time_entries = seed.time_entries.filter((e) => e.work_order_id !== gone)
    const c = (await load(seed)).crews.find((x) => x.id === 'one')!
    expect(c.leftOut).toContain('left out in August:')
    expect(c.leftOut).toContain('2 clock entry needs a look')
    expect(c.leftOut).toContain('1 clock still running')
    expect(c.leftOut).toContain('1 no clock time')
    // Those four days are not counted in jobs a day.
    expect(c.month).toMatchObject({ jobs: 16, jobsPerDay: 4 })
  })
  it('several lots at once: the hours are the labor report’s, split once', async () => {
    const seed = emptySeed()
    addCrew(seed, 'one', 'Sod crew')
    seed.users.push({ id: 'u', org_id: ORG, full_name: 'Pat' })
    const days = weekdays('2026-08', 12)
    days.forEach((day, i) => {
      const lots = [0, 1].map((k) => `${i}-${k}`)
      lots.forEach((l) => {
        seed.production_jobs.push({ id: `job${l}`, org_id: ORG, status: 'complete', completed_at: `${day}T20:00:00Z`, job_type: 'sod', estimated_hours: 2, property_id: null, address_text: `Lot ${l}` })
        seed.work_orders.push({ id: `wo${l}`, org_id: ORG, job_id: `job${l}`, trade: 'sod', status: 'completed', work_order_type: 'install', assigned_sub_id: 'one', scheduled_date: day, completed_at: `${day}T20:00:00Z`, created_at: `${day}T10:00:00Z` })
      })
      seed.time_entries.push({ id: `te${i}`, org_id: ORG, user_id: 'u', sub_id: 'one', work_order_id: `wo${i}-0`, production_job_id: `job${i}-0`, shared_work_order_ids: lots.map((l) => `wo${l}`), shared_job_ids: lots.map((l) => `job${l}`), kind: 'work', started_at: `${day}T13:00:00Z`, ended_at: `${day}T17:00:00Z`, source: 'lead_tap', end_source: 'lead_tap', needs_review: false, removed_at: null })
    })
    const { crews, fake } = await load(seed)
    const labor = await loadJobLabor(fake.client as never, ORG, ['job0-0', 'job0-1'])
    expect(Array.from(labor!.byJob.values()).map((s) => s.crewSeconds)).toEqual([7200, 7200])
    expect(crews[0].month).toMatchObject({ jobs: 24, jobsPerDay: 2, minutesPerJob: 120 })
    expect(crews[0].pace.time).toBe('2 hr a job. About 2 hr expected for this size.')
    expect(crews[0].basis).toBe('Expected time: the hours estimated on each job.')
  })
  it('clock-change days are counted by the company’s day, in real hours', async () => {
    const seed = emptySeed()
    addCrew(seed, 'one', 'Mowing crew 1')
    for (const day of ['2026-03-06', '2026-03-08', '2026-03-09']) addDay(seed, { crew: 'one', day, stops: lawns(MIX), utcOffset: day === '2026-03-06' ? 5 : 4 })
    // A stop that runs across the spring-forward hour: 01:30 to 03:30 on the wall is one real hour.
    addDay(seed, { crew: 'one', day: '2026-03-08', stops: [{ sqft: 3000, min: 60, gap: 0 }], startHour: 1.5, utcOffset: 5 })
    const c = (await load(seed)).crews[0]
    const march = c.chart.find((m) => m.key === '2026-03')!
    expect(march).toMatchObject({ jobs: 13 })
    expect(march.jobsPerDay).toBeCloseTo(13 / 3, 1)
  })
  it('no time clock entries at all: nothing is said', async () => {
    const seed = emptySeed()
    addCrew(seed, 'one', 'Mowing crew 1')
    const c = (await load(seed)).crews[0]
    expect(c.pace.standing).toBeNull()
    expect(c.month).toMatchObject({ jobs: 0, jobsPerDay: null, timeOnJobs: null })
  })
})
