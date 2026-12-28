/** @jest-environment jsdom */
/** A builder's lot leads with its number on the Schedule; a gate note travels with the card; visit changes are plain counts. */
import { render, screen } from '@testing-library/react'

import { LotLines, trayItems } from '@/components/schedule/schedule-kit'
import { dispatchCards } from '@/lib/dispatch'
import { lotHeading, shortDevelopment } from '@/lib/properties'
import { computeStatChange } from '@/lib/stat-change'
import { visitTiles } from '@/lib/visit-tiles'

const trade = { id: 't1', job_id: 'j1', job_number: '26-0001', trade: 'grading', customer_name: 'DR Horton', address_text: '1 Elm', lot_label: 'Lot 204 · Wakulla Station', community: 'Wakulla Station', lot: '204', access_notes: 'Gate code 4421', scheduled_date: '2027-03-15', scheduled_time_start: null, install_days: 1, assigned_sub_id: 'c1', status: 'scheduled' }
const cardsOf = (scheduled: Array<typeof trade | Record<string, unknown>>, visits: Array<Record<string, unknown>> = []) =>
  dispatchCards({ day: '2027-03-15', today: '2027-03-15', scheduled: scheduled as never, queue: [], visits: visits as never, tradeLabel: () => 'Grading' })

describe('a builder’s lot on a schedule card', () => {
  it('leads with the lot number, then development and builder', () => {
    expect(lotHeading({ community: 'Wakulla Station', lot: '204' }, 'DR Horton')).toEqual({ lead: 'Lot 204', under: 'Wakulla Station · DR Horton' })
    expect(lotHeading({ community: 'Wakulla Station', lot: null }, 'DR Horton')).toEqual({ lead: 'Wakulla Station', under: 'DR Horton' })
    expect(lotHeading({ community: null, lot: '204' }, 'Bill Cox')).toBeNull()
  })

  it('carries the heading and the gate note from a job and from a visit; an ordinary job has neither', () => {
    const [job] = cardsOf([trade])
    expect(job).toMatchObject({ where: 'Lot 204 · Wakulla Station', lot: { lead: 'Lot 204', under: 'Wakulla Station · DR Horton' }, access: 'Gate code 4421' })
    const [visit] = cardsOf([], [{ id: 'v1', planName: 'Final clean', step: 'service', status: 'scheduled', scheduledDate: '2027-03-15', customerName: 'DR Horton', address: '1 Elm', community: 'Wakulla Station', lot: '7', accessNotes: 'Key under mat', subId: 'c1', userId: null }])
    expect(visit).toMatchObject({ where: 'Lot 7 · Wakulla Station', lot: { lead: 'Lot 7' }, access: 'Key under mat' })
    const [home] = cardsOf([{ ...trade, lot_label: null, community: null, lot: null, access_notes: null, customer_name: 'Bill Cox' }])
    expect(home).toMatchObject({ where: '1 Elm', customerName: 'Bill Cox' })
    expect(home.lot).toBeUndefined()
    expect(home.access).toBeUndefined()
  })

  it('orders lots by development, then lot number', () => {
    const at = (id: string, community: string, lot: string) => ({ ...trade, id, community, lot, lot_label: `Lot ${lot} · ${community}` })
    expect(cardsOf([at('c', 'Oak', '10'), at('a', 'Pine', '1'), at('b', 'Oak', '9')]).map((c) => c.id)).toEqual(['b', 'c', 'a'])
  })

  it('never clamps or cuts the lot line', () => {
    render(<LotLines lot={{ lead: 'Lot 204', under: 'Wakulla Station · DR Horton' }} underClass="truncate" />)
    expect(screen.getByText('Lot 204').className).not.toMatch(/truncate|line-clamp/)
    expect(screen.getByText('Lot 204').className).toContain('text-ui-base')
  })
})

describe('Not assigned by builder', () => {
  it('groups a builder’s lots under one development, whatever the label says', () => {
    const q = (id: string, lot: string) => ({ id, job_id: `j${id}`, job_number: id, trade: 'grading', customer_name: 'DR Horton', address_text: null, lot_label: `Lot ${lot} · Wakulla Station`, community: 'Wakulla Station', lot, job_status: 'sold' })
    const queue = [q('1', '204'), q('2', '117')]
    const cards = dispatchCards({ day: '2027-03-15', today: '2027-03-15', scheduled: [], queue, visits: [], tradeLabel: () => 'Grading' })
    expect(trayItems(cards, queue).map((t) => [t.builder, t.development])).toEqual([['DR Horton', 'Wakulla Station'], ['DR Horton', 'Wakulla Station']])
  })
})

describe('visit numbers against last week', () => {
  it('says how many more or fewer, neither good nor bad', () => {
    expect(computeStatChange(10, 0, { vs: 'last week', count: true })).toMatchObject({ text: '10 more than last week', good: null })
    expect(computeStatChange(3, 5, { vs: 'last week', count: true })).toMatchObject({ text: '2 fewer than last week', good: null })
    expect(computeStatChange(4, 4, { vs: 'last week', count: true })).toMatchObject({ text: 'Same as last week', good: null })
  })

  it('every compared Visits tile is such a count', () => {
    const tiles = visitTiles({ week: 10, weekPrev: 0, done: 2, donePrev: 1, skipped: 1, skippedPrev: 0, noCrew: 0 }, { weekStart: '2027-03-15', today: '2027-03-17' })
    expect(tiles.filter((t) => t.compare).map((t) => t.compare?.count)).toEqual([true, true, true])
  })
})

test('a narrow card uses the development\u2019s short name; a short name is never cut to one word', () => {
  expect(shortDevelopment('The Reserve at Oak Ridge Townhomes')).toBe('Reserve at Oak Ridge')
  expect(shortDevelopment('Golden Estates')).toBe('Golden Estates')
  expect(lotHeading({ community: 'Oak Ridge Estates', lot: '7' }, 'DR Horton')).toEqual({ lead: 'Lot 7', under: 'Oak Ridge Estates · DR Horton', short: 'Oak Ridge · DR Horton' })
})
