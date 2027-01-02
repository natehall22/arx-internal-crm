/** @jest-environment node */
/* eslint-disable react/no-children-prop -- createElement in a .ts test: these components require `children` in their props. */
/** Category colors with symbols (one company switch): off changes nothing; on, a color says what a box is about. */
import { createHash } from 'crypto'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { BoxColorsProvider } from '@/components/ui/box-symbol'
import { PanelFact } from '@/components/ui/side-panel'
import { StatTiles } from '@/components/ui/stat-tiles'
import { COLLECT_STAGE_SOFT } from '@/lib/color-code'
import { INK, PEARL_SAGE, TINTS, boxTint, contrast, lookStyle, meaningFor, parseLookPatch, readCompanyLook, softColorsOn, tintFor, tintVars } from '@/lib/company-look'

const PRESETS = ['pearl_sage', 'precision', 'arx_charcoal', 'cream_gold', 'navy_gold'] as const
const render = (on: boolean, el: ReactElement) => renderToStaticMarkup(createElement(BoxColorsProvider, { on, children: el }))

/** `lookStyle` of each preset on main before this change (fc6de1bb): sha256 of its JSON. */
const MAIN_STYLE_HASHES: Record<string, string> = {
  pearl_sage: 'a57d597ce0fa18c978c6712b94134cbcb26e8236c58bec5238ebee056663bfa5',
  precision: '1d28abca1b1058be79e40f849dd0c3aa06291f56f0f3ddfdf7c7519869cae393',
  arx_charcoal: '7d8bfd4e6b066add9e7c83332e1f62de32a10a58e5f7b47d7b3fd423e17b1453',
  cream_gold: 'd08720cde46b364f309dec08827bde78bf033530dd47e3011e87ae28cb10bf4d',
  navy_gold: '334358c9ba107948d4aca52e0570f3f022036c36b6ff9f2640c72a311bcd1226',
}

describe('the switch', () => {
  it('is off unless the company stored it as on, and never draws on Plain', () => {
    for (const settings of [{}, null, { look: null }, { look: { preset: 'precision' } }, { look: { softColors: 'yes' } }, { look: { softColors: false } }]) {
      expect(softColorsOn(readCompanyLook(settings))).toBe(false)
    }
    expect(softColorsOn(readCompanyLook({ look: { softColors: true } }))).toBe(true)
    expect(softColorsOn(readCompanyLook({ look: { preset: 'plain', softColors: true } }))).toBe(false)
  })

  it('off: the variables are the ones every company had, byte for byte', () => {
    for (const preset of PRESETS) {
      expect([preset, createHash('sha256').update(JSON.stringify(lookStyle({ preset }))).digest('hex')]).toEqual([preset, MAIN_STYLE_HASHES[preset]])
      expect(lookStyle({ preset, softColors: false })).toEqual(lookStyle({ preset }))
    }
  })

  it('off: the same markup with or without the provider, and no symbol or big mark', () => {
    const tiles = createElement(StatTiles, { tiles: [{ label: 'To collect', value: 3, icon: 'money' }, { label: 'Stuck', value: 0 }] })
    const fact = createElement(PanelFact, { label: 'Contract', children: '$1' })
    for (const el of [tiles, fact]) {
      expect(render(false, el)).toBe(renderToStaticMarkup(el))
      expect(render(false, el)).not.toMatch(/data-symbol|data-tint-big/)
    }
    expect(render(false, fact)).toContain('data-tint="stone"')
  })

  it('is saved only as true or false', () => {
    expect(parseLookPatch({ preset: 'precision', softColors: true })).toEqual({ set: { preset: 'precision', softColors: true } })
    expect(parseLookPatch({ preset: 'precision', softColors: 'true' })).toHaveProperty('error')
    expect(parseLookPatch({ preset: 'precision' })).toEqual({ set: { preset: 'precision' } })
  })
})

describe('what each color means', () => {
  it.each([
    ['Scheduled', 'blue'], ['Appointments', 'blue'], ["Today's jobs", 'blue'], ['In progress', 'eucalyptus'], ['Production progress', 'eucalyptus'],
    ['Collected this week', 'sage'], ['Visits done', 'sage'], ['Quotes won', 'sage'], ['Accepted this week', 'sage'], ['Signed this week', 'sage'],
    ['To schedule', 'gold'], ['Needs scheduling', 'gold'], ['Waiting on the customer', 'gold'], ['Done, not billed yet', 'gold'], ['Ready to bill', 'gold'], ['No crew yet', 'gold'], ['Drafts', 'gold'],
    ['To collect', 'apricot'], ['Unpaid and overdue', 'apricot'], ['Unpaid by age', 'apricot'], ['Balance', 'apricot'], ['Owe money', 'apricot'], ['Approved, not paid', 'apricot'], ['Left to collect', 'apricot'],
    ['Contract', 'lavender'], ['Billed this week', 'lavender'], ['Profit and margin', 'lavender'], ['Gross margin', 'lavender'], ['Sold this month', 'lavender'],
    ['Overdue', 'rose'], ['Stuck', 'rose'], ['Needs you today', 'rose'], ['Needs attention', 'rose'],
    // Named, but none of the seven: plain.
    ['Active jobs', 'stone'], ['New this month', null], ['New this week', 'stone'], ['Customers', null], ['Won vs lost', null], ['Win rate', null], ['Paid hours', 'stone'], ['People with time', null], ['Cancellations this month', null],
  ])('%s', (label, tint) => expect(tintFor(label, true)).toBe(tint))

  it('the faint tints read every label as they did', () => {
    for (const [label, tint] of [['Needs scheduling', 'blue'], ['Quotes won', null], ['Active jobs', 'blue'], ['Unpaid', 'gold'], ['Contract', null], ['Billed this week', 'blue'], ['Paid hours', 'sage'], ['Outstanding', null]] as const) {
      expect([label, tintFor(label)]).toEqual([label, tint])
    }
    expect(boxTint('Contract', '$5', 'good')).toBe('sage')
    expect(meaningFor('Contract')).toBe('contract')
  })

  it('a tone, a zero and a failed read', () => {
    expect(boxTint('Stuck', 0, 'bad', true)).toBe('stone')
    expect(boxTint('Overdue', '$0', 'bad', true)).toBe('stone')
    expect(boxTint('Anything', null, undefined, true)).toBe('stone')
    expect(boxTint('Needs a look', 2, 'warn', true)).toBe('gold')
    expect(boxTint('To collect', '$9', 'warn', true)).toBe('apricot')
    expect(boxTint('Profit', '-$4', undefined, true)).toBe('rose')
    expect(boxTint('Plate', 'x', undefined, true)).toBeNull()
  })

  it('on: a symbol before the name, no chip, and a box with no meaning stays plain', () => {
    const html = render(true, createElement(StatTiles, { tiles: [{ label: 'Billed this week', value: '$4', money: true, icon: 'money' }, { label: 'Customers', value: 3 }] }))
    expect(html).toContain('data-symbol="sales"')
    expect(html).not.toContain('home-chip')
    expect(html).toContain('data-tint="lavender"')
    expect(html).toContain('data-tint="stone"')
    expect(html.match(/data-symbol=/g)).toHaveLength(1)
    const fact = render(true, createElement(PanelFact, { label: 'Balance', children: '$2' }))
    expect(fact).toContain('data-tint="apricot"')
    expect(fact).toContain('data-symbol="owed"')
  })
})

describe('text and symbols stay readable', () => {
  it('every switched-on surface: ink, accent and red at 4.5:1, the orange stage at 3:1', () => {
    for (const preset of PRESETS) {
      const style = lookStyle({ preset, softColors: true })
      const red = preset === 'pearl_sage' ? PEARL_SAGE.red : '#b42318'
      for (const [name, row] of Object.entries(TINTS)) {
        for (const size of 'soft' in row ? ['', '-big'] : ['']) for (const part of ['a', 'b']) {
          for (const ink of [INK, style['--theme-accent-ink'], red, '#991b1b']) expect([name + size, ink, contrast(ink, style[`--tint-${name}${size}-${part}`]) >= 4.5]).toEqual([name + size, ink, true])
          for (const ink of ['#e8efed', '#a4b4b2', style['--theme-accent-ink-dark'], '#fca5a5']) expect([name + size, ink, contrast(ink, style[`--tint-${name}${size}-${part}-dark`]) >= 4.5]).toEqual([name + size, ink, true])
        }
      }
    }
    expect(contrast(COLLECT_STAGE_SOFT, '#ffffff')).toBeGreaterThanOrEqual(3)
  })

  it('Pearl & Sage draws the approved colors exactly', () => {
    const style = lookStyle({ preset: 'pearl_sage', softColors: true })
    const small: Record<string, string[]> = { blue: ['#f5faff', '#d9ebff', '#c1d6ed'], eucalyptus: ['#f4fcfc', '#d3f3f2', '#badfde'], sage: ['#f6fcf8', '#d9f5e4', '#c1e1ce'], gold: ['#fffcf0', '#fff4c4', '#ede0a8'], apricot: ['#fff9f2', '#ffe9ca', '#edd3b0'], lavender: ['#f9f7ff', '#e9deff', '#d3c7ed'], rose: ['#fff7f8', '#fbdde2', '#ebc7cd'] }
    for (const [name, [a, b, line]] of Object.entries(small)) expect([style[`--tint-${name}-a`], style[`--tint-${name}-b`], style[`--tint-${name}-line`]]).toEqual([a, b, line])
    expect([style['--tint-lavender-big-a'], style['--tint-lavender-big-b'], style['--tint-lavender-big-line']]).toEqual(['#fcfbff', '#f1eaff', '#dbd2ee'])
    expect(Object.keys(tintVars(INK)).some((k) => /apricot|lavender|-big/.test(k))).toBe(false)
  })
})

describe('labels as the code writes them', () => {
  it.each([
    ['Owes (office)', 'apricot'], ['Owe money', 'apricot'], ['Balance', 'apricot'],
    ['Drafts overdue', 'rose'], ['Finished, unpaid', 'apricot'], ['Signed, late', 'rose'], ['Approved, not paid', 'apricot'],
  ])('%s', (label, tint) => expect(tintFor(label, true)).toBe(tint))

  it('"Owes" changes nothing with the switch off', () => expect(tintFor('Owes (office)')).toBeNull())

  it('the symbol stays off paper', () => {
    expect(render(true, createElement(PanelFact, { label: 'Balance', children: '$2' }))).toMatch(/<svg[^>]*print:hidden/)
  })
})
