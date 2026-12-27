import { developmentBoardHref } from '@/lib/development-board'
import { areaMeasureHref, cleanPropertyInput, formatPropertyAddress, propertiesDisplayMode, propertyDisplayName, propertyMapHref, propertyRowLines, type Property } from '@/lib/properties'

const prop = (over: Partial<Property> = {}): Property => ({
  id: 'p1', customer_id: 'c1', label: null, community: null, lot: null, address_line1: null, address_line2: null, city: null, state: null, zip: null,
  address_text: '12 Oak St, Concord, NC 28025', lat: null, lng: null, notes: null, access_notes: null, active: true, source: 'backfill',
  custom_fields: {}, created_at: '', updated_at: '', ...over,
})

describe('formatPropertyAddress', () => {
  it('joins the parts people read, skipping blanks', () => {
    expect(formatPropertyAddress({ address_line1: '12 Oak St', address_line2: ' ', city: 'Crawfordville', state: 'FL', zip: '32327' })).toBe('12 Oak St, Crawfordville, FL 32327')
    expect(formatPropertyAddress({ address_line1: '1 Main', zip: '32327' })).toBe('1 Main, 32327')
    expect(formatPropertyAddress({})).toBe('')
  })
})

describe('cleanPropertyInput', () => {
  it('create needs a street address and builds the one-line address', () => {
    expect(cleanPropertyInput({ city: 'X' }, 'create')).toEqual({ ok: false, error: 'Enter the street address' })
    const r = cleanPropertyInput({ label: ' Main office ', address_line1: '5 Elm', city: 'Tallahassee', state: 'FL', zip: '32301', access_notes: 'Gate 1234' }, 'create')
    expect(r).toEqual({ ok: true, value: { label: 'Main office', address_line1: '5 Elm', city: 'Tallahassee', state: 'FL', zip: '32301', access_notes: 'Gate 1234', address_text: '5 Elm, Tallahassee, FL 32301' } })
  })
  it('edit of one part rebuilds the whole line from the stored parts', () => {
    const r = cleanPropertyInput({ city: 'Wakulla' }, 'edit', { address_line1: '5 Elm', city: 'Tallahassee', state: 'FL', zip: '32301' })
    expect(r).toEqual({ ok: true, value: { city: 'Wakulla', address_text: '5 Elm, Wakulla, FL 32301' } })
  })
  it('edit of notes only leaves the address alone; blank text clears to null', () => {
    expect(cleanPropertyInput({ notes: '  ' }, 'edit', { address_line1: '5 Elm' })).toEqual({ ok: true, value: { notes: null } })
  })
  it('clearing line 1 is refused; limits and coordinates are checked', () => {
    expect(cleanPropertyInput({ address_line1: '' }, 'edit', { address_line1: '5 Elm' }).ok).toBe(false)
    expect(cleanPropertyInput({ address_line1: 'x', label: 'y'.repeat(81) }, 'create').ok).toBe(false)
    expect(cleanPropertyInput({ address_line1: 'x', lat: 91 }, 'create').ok).toBe(false)
    expect(cleanPropertyInput({ address_line1: 'x', lat: '30.1', lng: -84.3 }, 'create')).toMatchObject({ ok: true, value: { lat: 30.1, lng: -84.3 } })
    expect(cleanPropertyInput({ address_line1: 'x', active: false }, 'create').ok).toBe(false)
    expect(cleanPropertyInput({ active: 'no' }, 'edit').ok).toBe(false)
    expect(cleanPropertyInput({ active: false }, 'edit')).toEqual({ ok: true, value: { active: false } })
    expect(cleanPropertyInput(null, 'edit').ok).toBe(false)
    expect(cleanPropertyInput({ bogus: 1 }, 'edit').ok).toBe(false)
  })
})

describe('propertiesDisplayMode — a company that never uses properties sees nothing new', () => {
  const base = { ready: true, hasPropertyFields: false, canEdit: true }
  it('one plain backfilled home: just the add link for editors, nothing for viewers', () => {
    expect(propertiesDisplayMode({ ...base, properties: [prop()] })).toBe('link')
    expect(propertiesDisplayMode({ ...base, canEdit: false, properties: [prop()] })).toBe('none')
    expect(propertiesDisplayMode({ ...base, properties: [] })).toBe('link')
  })
  it('full card once there is more than an address', () => {
    expect(propertiesDisplayMode({ ...base, properties: [prop(), prop({ id: 'p2' })] })).toBe('full')
    expect(propertiesDisplayMode({ ...base, properties: [prop({ label: 'Office' })] })).toBe('full')
    expect(propertiesDisplayMode({ ...base, properties: [prop({ access_notes: 'gate' })] })).toBe('full')
    expect(propertiesDisplayMode({ ...base, properties: [prop({ active: false })] })).toBe('full')
    expect(propertiesDisplayMode({ ...base, properties: [prop({ custom_fields: { f: 'x' } })] })).toBe('full')
    expect(propertiesDisplayMode({ ...base, hasPropertyFields: true, properties: [] })).toBe('full')
  })
  it('nothing before the migration is applied', () => {
    expect(propertiesDisplayMode({ ...base, ready: false, properties: [] })).toBe('none')
  })
})

it('display name and map link', () => {
  expect(propertyDisplayName(prop({ label: 'Office' }))).toBe('Office · 12 Oak St, Concord, NC 28025')
  expect(propertyMapHref(prop())).toContain('query=12%20Oak%20St')
  expect(propertyMapHref(prop({ lat: 30.1, lng: -84.3 }))).toContain('query=30.1%2C-84.3')
})

describe('propertyRowLines (a lot with no street address shows once)', () => {
  const base = { label: null, community: 'Cherry Oaks', lot: '1' }
  it('the made-up "Lot 1, Cherry Oaks" address is not repeated under "Lot 1 · Cherry Oaks"', () => {
    expect(propertyRowLines({ ...base, address_text: 'Lot 1, Cherry Oaks' })).toEqual({ lot: null, title: 'Lot 1 · Cherry Oaks' })
    expect(propertyRowLines({ ...base, address_text: ' lot 1,  cherry oaks ' })).toEqual({ lot: null, title: 'Lot 1 · Cherry Oaks' })
  })
  it('a lot with a real address or a name keeps both lines', () => {
    expect(propertyRowLines({ ...base, address_text: '120 Oak Ridge Dr, Concord, NC' })).toEqual({ lot: 'Lot 1 · Cherry Oaks', title: '120 Oak Ridge Dr, Concord, NC' })
    expect(propertyRowLines({ ...base, label: 'Model home', address_text: 'Lot 1, Cherry Oaks' })).toEqual({ lot: 'Lot 1 · Cherry Oaks', title: 'Model home' })
  })
  it('a plain property is just its address', () => {
    expect(propertyRowLines({ label: null, community: null, lot: null, address_text: '5 Main St' })).toEqual({ lot: null, title: '5 Main St' })
  })
})

describe('property wording', () => {
  it('uses "No longer serviced" / "Serviced again" and never the old Turn off words', async () => {
    const src = (await import('fs')).readFileSync('components/customer-file/PropertiesCard.tsx', 'utf8') as string
    expect(src).toContain("'No longer serviced' : 'Serviced again'")
    expect(src).toContain('Marked no longer serviced')
    expect(src).not.toMatch(/Turn off|Turn back on|turned-off/)
  })
  it('server strings about a property use the same words', async () => {
    const fs = await import('fs')
    for (const f of ['lib/properties-db.ts', 'lib/service-plans-db.ts', 'lib/properties.ts']) {
      const text = fs.readFileSync(f, 'utf8')
      expect(text).not.toMatch(/propert[^'\n]*(turned off|turn it back on)|(turned off|turn it back on)[^'\n]*propert/i)
    }
    expect(fs.readFileSync('lib/properties-db.ts', 'utf8')).toContain('Serviced again')
  })
})

describe('header "+ Add property"', () => {
  const read = async (f: string) => (await import('fs')).readFileSync(f, 'utf8') as string
  it('the old portal slot stays deleted', async () => {
    const fs = await import('fs')
    expect(fs.existsSync('components/customer-file/PropertyActionsSlot.tsx')).toBe(false)
    for (const f of ['components/customer-file/FileHeader.tsx', 'components/customer-file/PropertiesCard.tsx', 'components/customers/CustomerInfoCard.tsx']) {
      expect(await read(f)).not.toMatch(/PropertyActionsSlot|PROPERTY_ACTIONS_SLOT_ID|headerSlot|propertySlot/)
    }
  })
  it('the header button is the card itself (ONE dialog, ONE rule), mounted by the file page / no-deal page, not inside Overview', async () => {
    const card = await read('components/customer-file/PropertiesCard.tsx')
    expect(card).toContain('headerOnly')
    expect(card.match(/Add a property/g)).toHaveLength(1) // one add dialog
    expect(card.match(/propertiesDisplayMode\(/g)).toHaveLength(1) // one display rule; the header face renders after it
    expect(card.indexOf("if (mode === 'none') return null")).toBeLessThan(card.indexOf('if (headerOnly)'))
    expect(card).toContain('canEdit ? (\n            <Button type="button" variant="secondary" onClick={openNew} data-phone-more="add-property" className={phoneInMore ? \'max-sm:hidden\' : undefined}>') // only people who may edit
    const layout = await read('app/c/[customerId]/d/[dealId]/layout.tsx')
    const page = await read('components/customer-file/FileSinglePage.tsx')
    expect(page).toContain('HeaderAddActions')
    expect(page).toContain('property = !!extras && !builder')
    expect(page).toContain('mayStartDeal(')
    expect(page).toContain('<PropertyCard properties={extras?.properties ?? []} add={headerAdds} />')
    expect(layout).toContain('loadHeaderExtras') // the slim read, not the Overview's full one
    expect(layout).not.toContain('loadCustomerExtrasOnce')
    expect(layout).toMatch(/Promise\.all\(\[[^\]]*loadBuilderState/)
    // New deal: ONE creator, in the header; not also on the Account card
    expect(await read('components/customer-file/AccountCard.tsx')).not.toContain('CreateAddOnOpportunityButton')
    expect(await read('components/customer-file/CustomerRecords.tsx')).toContain('<CreateAddOnOpportunityButton')
    expect(await read('app/c/[customerId]/page.tsx')).toContain('HeaderAddActions')
    expect(await read('components/customers/CustomerInfoCard.tsx')).toContain('{addProperty}')
  })
  it('with the header button the deal Overview and the no-deal page drop the buried add link', async () => {
    expect(await read('components/customer-file/TabBody.tsx')).toMatch(/<CustomerRecords [^>]*headerAdd (hideInvoices )?\/>/)
    expect(await read('app/c/[customerId]/page.tsx')).toMatch(/<CustomerRecords [^>]*headerAdd \/>/)
    expect(await read('components/customer-file/PropertiesCard.tsx')).toContain('canEdit && !headerAdd')
  })
})

describe('areaMeasureHref (the yard measure link for one lot)', () => {
  it('opens the measure screen for this customer and property', () => {
    expect(areaMeasureHref('c1', 'p9')).toBe('/tools/area-measure?customer_id=c1&property_id=p9')
    expect(areaMeasureHref('c1', 'p9', { opportunityId: 'd1', from: 'm2' })).toBe('/tools/area-measure?customer_id=c1&property_id=p9&opportunity_id=d1&from=m2')
  })
})

describe('developmentBoardHref (the one board address)', () => {
  it('builder + development, builder only, development only, neither', () => {
    expect(developmentBoardHref('c1', 'Oak Ridge')).toBe('/ops/developments?customer=c1&development=Oak%20Ridge')
    expect(developmentBoardHref('c1', null)).toBe('/ops/developments?customer=c1')
    expect(developmentBoardHref(null, 'Oak Ridge')).toBe('/ops/developments?development=Oak%20Ridge')
    expect(developmentBoardHref(null, null)).toBe('/ops/developments')
  })
})
