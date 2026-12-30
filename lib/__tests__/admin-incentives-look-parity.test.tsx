/**
 * Restyling Admin → Sisu → Heats / Cycles / Badges must not change what it says, does or sends. The snapshot was written by
 * running this file on the screen BEFORE the restyle (feat/light-tints fcaa278d) with the same sample data.
 * Changed on purpose since (2026-12-30): one tab row (links, drawn with the screen here), plain words, company-zone
 * days, roles in words, and the badge picture takes a drop.
 */
import { act, fireEvent, render, screen } from '@testing-library/react'

import { HARNESS_ADMIN_INCENTIVES as DATA, HARNESS_PAYOUT_QUEUE } from '@/e2e/fixtures'
import { formatDate } from '@/lib/format'
import AdminIncentivesClient from '@/app/admin/sisu/incentives/AdminIncentivesClient'
import SisuHubNav from '@/app/admin/sisu/SisuHubNav'

let did: string[] = []
let search = ''
jest.mock('next/navigation', () => ({ usePathname: () => '/admin/sisu/incentives', useSearchParams: () => new URLSearchParams(search) }))
jest.mock('@/hooks/useOrgFeatures', () => ({ useOrgTimeZone: () => 'America/New_York' }))
jest.mock('@/components/ui/toast', () => ({ toast: Object.assign((m: string) => did.push(`TOAST ${m}`), { error: (m: string) => did.push(`ERROR ${m}`), success: (m: string) => did.push(`OK ${m}`) }) }))
jest.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: async (o: unknown) => { did.push(`CONFIRM ${JSON.stringify(o)}`); return true } }))

// The new heat and cycle forms start on today: hold the day still, leave the timers real.
beforeAll(() => {
  const real = Date
  const now = real.parse('2026-12-29T17:00:00Z')
  global.Date = class extends real {
    constructor(...a: unknown[]) { super(...((a.length ? a : [now]) as [number])) }
    static now() { return now }
  } as DateConstructor
})

const serve = (data: unknown, ok = true) => {
  did = []
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body
    did.push(`${init?.method ?? 'GET'} ${url}${body ? ` ${typeof body === 'string' ? body : `file:${((body as FormData).get('file') as File).name}`}` : ''}`)
    const u = String(url)
    return { ok, status: ok ? 200 : 500, json: async () => (!ok ? { error: 'The database is busy.' } : u.includes('payout_queue') ? HARNESS_PAYOUT_QUEUE : u.includes('/image') ? { image_url: 'https://example.test/badge.png' } : data) }
  }) as never
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

const clean = (s: string) => s.replace(/\s+/g, ' ').trim()
const named = (name: string) => Array.from(document.querySelectorAll<HTMLElement>('button')).filter((b) => clean(b.textContent ?? '') === name || b.title === name)
/** A tap. The kit's tabs pick on mouse down, a plain button on click. */
const tap = async (name: string, nth = 0) => {
  const link = links().find((a) => clean(a.textContent ?? '') === name)
  if (link) return follow(link.getAttribute('href')!)
  const el = named(name)[nth]
  if (!el) throw new Error(`no button "${name}" #${nth}`)
  fireEvent.click(el)
  await flush()
}
const links = () => Array.from(document.querySelectorAll('a'))
/** A tab is a link: the page is asked for again with the new address, and the screen stays mounted. */
let again: (tab?: 'cycles' | 'badges') => void
const follow = async (href: string) => {
  did.push(`GO ${href}`)
  search = href.split('?')[1] ?? ''
  again((new URLSearchParams(search).get('tab') as 'cycles' | 'badges' | null) ?? undefined)
  await flush()
}
const screenAt = (tab?: 'cycles' | 'badges') => <><SisuHubNav /><AdminIncentivesClient currentUserId="me" initialTab={tab} /></>
const type = (placeholder: string, value: string) => fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } })
const pick = (value: string) => {
  const select = Array.from(document.querySelectorAll('select')).find((s) => Array.from(s.options).some((o) => o.value === value))!
  fireEvent.change(select, { target: { value } })
}

/** Every amount, button, link and box on the screen, and which of the sample's words are on it. */
function said() {
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const money: string[] = []
  for (let n = walk.nextNode(); n; n = walk.nextNode()) money.push(...(n.textContent?.match(/[-+−]?\$\d[\d,]*(\.\d\d)?/g) ?? []))
  const text = clean(document.body.textContent ?? '')
  const words = [
    ...DATA.heats.flatMap((h) => [h.name, h.description, String(h.threshold), h.reward_note, h.starts_at.split('T')[0], h.ends_at.split('T')[0]]),
    ...DATA.cycles.flatMap((c) => [c.label, c.cadence, c.starts_at.split('T')[0], c.ends_at.split('T')[0]]),
    ...DATA.badges.flatMap((b) => [b.name, b.description]),
    ...DATA.users.map((u) => u.full_name), 'Sales Rep', 'sales_rep',
    'Inspections Set', 'Closed Sales', 'Doors Knocked', 'Close Rate (%)', 'Doors Knocked Milestone (weekly threshold) (300)', 'First Closed Sale', 'Heat Winner',
    'On payroll — pending owner approval', 'pay by hand', 'No qualified winners for this cycle yet', 'No Heats found', 'No cycles created yet', 'No badges created yet',
    'Name is required', 'Cash and gift-card rewards are set by an owner or admin.', 'Winners show up in the prize store for the owner to approve and hand out. No money, no points.',
    'Save the badge first, then you can upload a custom image.', 'Recognition', 'Prize · Company hat', 'The database is busy.', 'Not yet locked', 'Locked', 'Open', 'Draft', 'Active', 'Completed', 'Cancelled',
    'All roles', 'Field Marketer / Setter', 'Closer', 'Sales Manager', 'Visible on leaderboard', 'Team members can see this Heat and their progress',
  ].filter(Boolean) as string[]
  // A date may be drawn in words ("Dec 1, 2026"): the same day.
  const there = (w: string) => text.includes(w) || (/^\d{4}-\d{2}-\d{2}$/.test(w) && text.includes(formatDate(w)))
  return {
    money: money.sort(),
    buttons: Array.from(document.querySelectorAll('button')).map((b) => `${clean(b.textContent ?? '') || b.title}${b.disabled ? ' [off]' : ''}`).sort(),
    links: Array.from(document.querySelectorAll('a')).map((a) => `${clean(a.textContent ?? '')} -> ${a.getAttribute('href')}`).sort(),
    boxes: Array.from(document.querySelectorAll<HTMLInputElement>('input, select, textarea')).map((i) => `${i.tagName.toLowerCase()} ${i.type} ${i.type === 'checkbox' ? i.checked : i.type === 'file' ? '' : i.value} ${i.placeholder ?? ''}${i.disabled ? ' [off]' : ''}${i instanceof HTMLSelectElement ? ` of ${Array.from(i.options).map((o) => `${o.value}=${o.textContent}`).join('|')}` : ''}${i.accept ? ` accept ${i.accept}` : ''}${i.maxLength > 0 ? ` max ${i.maxLength}` : ''}${i.min ? ` min ${i.min}` : ''}${i.step ? ` step ${i.step}` : ''}`),
    words: Array.from(new Set(words.filter(there))).sort(),
    did: did.slice(),
  }
}
const see = (label: string) => expect(said()).toMatchSnapshot(label)
const open = async (data: unknown = DATA, ok = true, tab?: 'cycles' | 'badges') => {
  serve(data, ok)
  search = tab ? `tab=${tab}` : ''
  const view = render(screenAt(tab))
  again = (t) => view.rerender(screenAt(t))
  await flush()
}

describe('the Sisu heats, cycles and badges screen says and does the same after the restyle', () => {
  it('heats: the list and its filters', async () => {
    await open()
    see('all')
    for (const f of ['Active', 'Draft', 'Completed', 'All']) { await tap(f); see(f) }
  })

  it('heats: the four steps of a new heat, then publish', async () => {
    await open()
    await tap('+ New Heat'); see('step 1')
    type('e.g., June Inspection Blitz', 'Blitz')
    type('Short description shown to the team', 'Go')
    pick('closed_sales'); type('e.g., 10', '12'); see('step 1 filled')
    await tap('Next →'); see('step 2 cash')
    await tap('Recognition Only'); see('step 2 recognition')
    await tap('Prize'); see('step 2 prize')
    pick('Cooler'); see('step 2 prize picked')
    await tap('Gift Card'); type('e.g., 100', '75'); type('e.g., "Amazon gift card via manager"', 'From Sam'); see('step 2 gift card')
    await tap('← Back'); see('back on 1')
    await tap('Next →'); await tap('Next →'); see('step 3')
    const boxes = () => Array.from(document.querySelectorAll<HTMLInputElement>('input[type=checkbox]'))
    fireEvent.click(boxes()[1]); fireEvent.click(boxes()[4]); see('step 3 one role, hidden')
    fireEvent.click(boxes()[0]); see('step 3 all roles')
    await tap('Next →'); see('review')
    await tap('Publish Now'); see('published')
  })

  it('heats: missing answers are said, a draft saves, Cancel closes', async () => {
    await open()
    await tap('+ New Heat')
    for (let i = 0; i < 3; i++) await tap('Next →')
    await tap('Save as Draft'); see('nothing filled')
    for (let i = 0; i < 3; i++) await tap('← Back')
    type('e.g., June Inspection Blitz', 'Blitz'); type('e.g., 10', '3')
    await tap('Next →'); await tap('Recognition Only'); await tap('Next →'); await tap('Next →'); await tap('Save as Draft'); see('saved draft')
    await tap('+ New Heat'); await tap('Cancel'); see('closed')
  })

  it('heats: edit, publish a finished one, and cancel', async () => {
    await open()
    await tap('Edit', 0); see('edit step 1')
    for (let i = 0; i < 3; i++) await tap('Next →')
    see('edit review')
    await tap('Save Changes'); see('saved')
    await tap('Edit', 2)
    for (let i = 0; i < 3; i++) await tap('Next →')
    see('completed heat review')
    for (let i = 0; i < 3; i++) await tap('← Back')
    await tap('Cancel', named('Cancel').length - 1)
    await tap('Cancel', 0); see('cancel asked')
  })

  it('heats: a person who may not set money', async () => {
    await open({ ...DATA, heatOptions: { canSetMoneyReward: false, metrics: ['inspections_set'], rewardTypes: ['recognition'], prizeItems: [] } })
    await tap('+ New Heat'); see('step 1')
    await tap('Next →'); see('step 2')
  })

  it('cycles: list, new cycle, payout queue and lock', async () => {
    await open()
    await tap('Cycles (2)'); see('cycles')
    await tap('+ New Cycle'); see('new cycle')
    await tap('Create Cycle'); see('no label')
    type('e.g., "Week of 2026-06-08" or "June 2026"', 'January 2027'); pick('monthly')
    await tap('Create Cycle'); see('created')
    await tap('+ New Cycle'); await tap('Cancel'); see('closed')
    await tap('Payout Queue'); see('payout open week')
    await tap('Lock Cycle', named('Lock Cycle').length - 1); see('locked from the queue')
    await tap('Close'); await tap('View Payout'); see('payout locked month')
    await tap('Close'); await tap('Lock Cycle'); see('locked from the list')
  })

  it('badges: list, on and off, edit with a picture, award, new', async () => {
    await open(DATA, true, 'badges'); see('badges')
    await tap('Deactivate'); see('turned off')
    await tap('Activate'); see('turned on')
    await tap('Edit', 0); see('edit')
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'medal.png', { type: 'image/png' })] } }); await flush(); see('uploaded')
    await tap('Remove'); see('removed')
    await tap('Update Badge'); see('updated')
    await tap('Award Manually', 0); see('award')
    pick('u2'); type('Why are you awarding this?', 'Great week'); see('award filled')
    await tap('Award Badge'); see('awarded')
    await tap('+ New Badge'); see('new')
    await tap('Create Badge'); see('no name')
    type('e.g., Inspection All-Star', 'All-Star'); pick('close_rate_threshold'); type('e.g., 50', '40'); see('new filled')
    await tap('Create Badge'); see('created')
    await tap('+ New Badge'); await tap('Cancel'); see('closed')
  })

  it('a day is the company\'s day: an end stored late on Dec 31 Eastern shows Dec 31', async () => {
    const late = '2027-01-01T04:59:59.999Z' // 11:59 pm on Dec 31 in New York
    const data = {
      ...DATA,
      heats: [{ ...DATA.heats[0], starts_on: undefined, ends_on: undefined, ends_at: late }],
      // The second cycle is how this screen saves one: the picked day, kept as midnight UTC.
      cycles: [{ ...DATA.cycles[0], ends_at: late }, { ...DATA.cycles[1], starts_at: '2026-12-01T00:00:00+00:00', ends_at: '2026-12-31T00:00:00+00:00' }],
    }
    await open(data)
    const row = (i: number) => clean(document.querySelectorAll('tbody tr')[i].textContent ?? '')
    expect(row(0)).toContain('to Dec 31, 2026')
    await tap('Edit', 0)
    for (let i = 0; i < 2; i++) await tap('Next →')
    expect(document.querySelectorAll<HTMLInputElement>('input[type=date]')[1].value).toBe('2026-12-31')
    for (let i = 0; i < 2; i++) await tap('← Back')
    await tap('Cancel', named('Cancel').length - 1)
    await tap('Cycles (2)')
    expect(row(0)).toContain('Dec 31, 2026')
    expect(row(0)).not.toContain('2027')
    expect(row(1)).toContain('Dec 1, 2026')
    expect(row(1)).toContain('Dec 31, 2026')
  })

  it('one row of tabs marks the current one, and a badge picture can be dropped', async () => {
    await open()
    const current = () => links().filter((a) => a.getAttribute('aria-current') === 'page').map((a) => clean(a.textContent ?? ''))
    expect(current()).toEqual(['Heats (4)'])
    await tap('Cycles (2)'); expect(current()).toEqual(['Cycles (2)'])
    await tap('Badges (3)'); expect(current()).toEqual(['Badges (3)'])
    expect(screen.queryByRole('tablist')).toBeNull()
    await tap('Edit', 0)
    did = []
    fireEvent.drop(screen.getByRole('button', { name: 'Drop the picture here, or tap to upload' }), { dataTransfer: { files: [new File(['x'], 'medal.png', { type: 'image/png' })] } })
    await flush()
    expect(did[0]).toBe('POST /api/admin/incentives/badges/b1/image file:medal.png')
  })

  it('tabs change the address', async () => {
    await open()
    await tap('Badges (3)'); await tap('Heats (4)'); see('there and back')
  })

  it('empty, then seeding the default badges', async () => {
    await open({ heats: [], cycles: [], badges: [], users: [], heatOptions: DATA.heatOptions })
    see('heats')
    await tap('Draft'); see('heats draft')
    await tap('Cycles (0)'); see('cycles')
    await tap('Badges (0)'); see('badges')
    await tap('Seed Default Badges'); see('seeded')
  })

  it('a load that fails says why', async () => {
    await open(DATA, false)
    see('error')
  })
})

/** Answers each payout queue request by hand, so late and failed answers can be played. */
function byHand() {
  const asked: Array<{ cycle: string; answer: (body: unknown, ok?: boolean) => Promise<void>; drop: () => Promise<void> }> = []
  const rest = global.fetch
  global.fetch = jest.fn((url: string, init?: RequestInit) => {
    if (!String(url).includes('payout_queue')) return rest(url, init)
    return new Promise((done, fail) => {
      asked.push({
        cycle: String(url).split('cycle_id=')[1],
        answer: async (body, ok = true) => { done({ ok, status: ok ? 200 : 500, json: async () => body } as Response); await flush() },
        drop: async () => { fail(new Error('offline')); await flush() },
      })
    })
  }) as never
  return asked
}
const dialog = () => clean(screen.getByRole('dialog').textContent ?? '')

describe('the payout dialog only ever shows the cycle it names', () => {
  it('clears the last cycle\'s winners when another is opened', async () => {
    await open(DATA, true, 'cycles')
    const asked = byHand()
    await tap('Payout Queue'); await asked[0].answer(HARNESS_PAYOUT_QUEUE)
    expect(dialog()).toContain('Jordan Vale')
    await tap('Close'); await tap('View Payout')
    expect(dialog()).not.toContain('Jordan Vale')
    expect(screen.getByRole('status', { name: 'Loading winners' })).toBeTruthy()
  })

  it('says it could not load, and Try again asks once more', async () => {
    await open(DATA, true, 'cycles')
    const asked = byHand()
    await tap('Payout Queue'); await asked[0].answer({ error: 'busy' }, false)
    expect(dialog()).toContain('Could not load')
    expect(dialog()).not.toContain('No qualified winners')
    await tap('Try again'); await asked[1].drop()
    expect(dialog()).toContain('Could not load')
    await tap('Try again'); await asked[2].answer(HARNESS_PAYOUT_QUEUE)
    expect(asked.map((a) => a.cycle)).toEqual(['c1', 'c1', 'c1'])
    expect(dialog()).toContain('Jordan Vale')
    expect(dialog()).not.toContain('Could not load')
  })

  it('ignores an answer for a cycle that is no longer open', async () => {
    await open(DATA, true, 'cycles')
    const asked = byHand()
    await tap('Payout Queue'); await tap('Close'); await tap('View Payout')
    await asked[1].answer({ achievements: [] })
    await asked[0].answer(HARNESS_PAYOUT_QUEUE)
    expect(dialog()).toContain('November 2026')
    expect(dialog()).toContain('No qualified winners')
    expect(dialog()).not.toContain('Jordan Vale')
    // A late failure does not replace a good answer either.
    await tap('Close'); await tap('Payout Queue'); await tap('Close'); await tap('View Payout')
    await asked[3].answer(HARNESS_PAYOUT_QUEUE); await asked[2].drop()
    expect(dialog()).not.toContain('Could not load')
  })

  it('the locked date is the company\'s day', async () => {
    await open({ ...DATA, cycles: [{ ...DATA.cycles[1], locked_at: '2026-12-03T02:30:00+00:00' }] }, true, 'cycles')
    await tap('View Payout')
    expect(dialog()).toContain('Locked Dec 2, 2026')
  })
})

describe('small things on the Sisu screen', () => {
  it('the picture rules stay when a badge has a picture', async () => {
    await open({ ...DATA, badges: [{ ...DATA.badges[0], image_url: 'https://example.test/badge.png' }] }, true, 'badges')
    await tap('Edit')
    expect(dialog()).toContain('JPEG, PNG, WebP or GIF · max 10 MB')
  })

  it('a tapped tab is underlined before the page arrives', async () => {
    await open()
    const tab = (name: string) => links().find((a) => clean(a.textContent ?? '') === name)!
    const lined = () => links().filter((a) => a.className.includes('border-bottom-color')).map((a) => clean(a.textContent ?? ''))
    expect(lined()).toEqual(['Heats (4)'])
    fireEvent.click(tab('Contests'))
    expect(lined()).toEqual(['Contests'])
    expect(tab('Heats (4)').getAttribute('aria-current')).toBe('page') // still the page on screen
    // Opening in a new window does not move it.
    fireEvent.click(tab('Accountability'), { metaKey: true })
    expect(lined()).toEqual(['Contests'])
  })

  it('finished steps and the switch knob use colors that change with dark mode', async () => {
    await open(DATA, true, 'badges')
    const knob = () => screen.getAllByTitle('Deactivate')[0].querySelector('span > span')!.className
    expect(knob()).toContain('var(--p-t-ink')
    expect(knob()).not.toContain('bg-gray-900')
    await tap('Heats (4)'); await tap('+ New Heat')
    const bars = Array.from(screen.getByRole('dialog').querySelectorAll('[aria-hidden="true"] > div')).map((d) => d.className)
    expect(bars[0]).toContain('var(--p-t-ink')
    expect(bars.join(' ')).not.toContain('bg-gray-900')
  })
})
