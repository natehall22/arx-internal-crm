/** @jest-environment node */
/**
 * Deal names for calendar labels are read with the service client (lib/calendar-deal-names.ts), so:
 *   - deriveCalendarAccess denies field roles BEFORE any grant (a setter / Field Tech custom role with scheduling:manage_team gets 'none');
 *   - the reader returns only deals the calendar level covers: company (admin), region, team; never another company's.
 */
import { readCalendarDealNames } from '@/lib/calendar-deal-names'
import { deriveCalendarAccess } from '@/lib/permissions'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const withPerms = (names: string[], role: { name?: string; display_name?: string } = {}) => ({
  ...role,
  role_permissions: names.map((n) => ({ permission: { name: n } })),
})

describe('deriveCalendarAccess: field roles are denied before any grant', () => {
  test.each(['setter', 'canvasser', 'inside_sales', 'field_tech'])('%s with scheduling grants -> none', (role) => {
    expect(deriveCalendarAccess({ role, custom_role: withPerms(['scheduling:manage_team', 'scheduling:manage_region', 'scheduling:manage_queue']) })).toBe('none')
  })
  test('a custom role NAMED Field Tech / Setter with a team grant -> none', () => {
    expect(deriveCalendarAccess({ role: 'custom', custom_role: withPerms(['scheduling:manage_team'], { name: 'field_tech', display_name: 'Field Tech' }) })).toBe('none')
    expect(deriveCalendarAccess({ role: 'custom', custom_role: withPerms(['admin:full'], { name: 'lead_setter', display_name: 'Lead Setter' }) })).toBe('none')
  })
  test('a setter MANAGER custom role keeps its grant; managers and admins unchanged', () => {
    expect(deriveCalendarAccess({ role: 'custom', custom_role: withPerms(['scheduling:manage_team'], { name: 'setter_manager', display_name: 'Setter Manager' }) })).toBe('team')
    expect(deriveCalendarAccess({ role: 'sales_manager' })).toBe('team')
    expect(deriveCalendarAccess({ role: 'regional_manager' })).toBe('regional')
    expect(deriveCalendarAccess({ role: 'admin' })).toBe('admin')
    expect(deriveCalendarAccess({ role: 'closer', custom_role: withPerms(['scheduling:manage_team']) })).toBe('team')
    expect(deriveCalendarAccess({ role: 'closer' })).toBe('none')
  })
})

describe('readCalendarDealNames: only what the calendar level covers', () => {
  const ORG = 'org-a'
  const db = createFakeDb({
    users: [
      { id: 'me', org_id: ORG, team_id: 't1', region_id: 'r1' },
      { id: 'mate', org_id: ORG, team_id: 't1', region_id: 'r1' },
      { id: 'region-rep', org_id: ORG, team_id: 't2', region_id: 'r1' },
      { id: 'far-rep', org_id: ORG, team_id: 't3', region_id: 'r2' },
      { id: 'other-co', org_id: 'org-b', team_id: 't1', region_id: 'r1' },
    ],
    opportunities: [
      { id: 'd-mate', org_id: ORG, address_text: 'Mate deal', owner_user_id: 'mate' },
      { id: 'd-appt', org_id: ORG, address_text: 'Appt deal', owner_user_id: 'far-rep' },
      { id: 'd-region', org_id: ORG, address_text: 'Region deal', setter_user_id: 'region-rep' },
      { id: 'd-far', org_id: ORG, address_text: 'Far deal', assigned_user_id: 'far-rep' },
      { id: 'd-other-co', org_id: 'org-b', address_text: 'Other company', owner_user_id: 'other-co' },
    ],
    scheduled_appointments: [{ id: 'a1', org_id: ORG, opportunity_id: 'd-appt', closer_user_id: 'mate', canvasser_user_id: null }],
  })
  const viewer = { id: 'me', org_id: ORG, team_id: 't1', region_id: 'r1' }
  const ids = ['d-mate', 'd-appt', 'd-region', 'd-far', 'd-other-co']
  const client = db.client as never

  test('team: deals with a teammate on them (owner/setter/assigned or appointment closer/canvasser)', async () => {
    expect(await readCalendarDealNames(client, viewer, 'team', ids)).toEqual({ 'd-mate': 'Mate deal', 'd-appt': 'Appt deal' })
  })
  test('regional: adds the region, not other regions', async () => {
    expect(await readCalendarDealNames(client, viewer, 'regional', ids)).toEqual({ 'd-mate': 'Mate deal', 'd-appt': 'Appt deal', 'd-region': 'Region deal' })
  })
  test('admin: the whole company, never another company', async () => {
    expect(Object.keys(await readCalendarDealNames(client, viewer, 'admin', ids)).sort()).toEqual(['d-appt', 'd-far', 'd-mate', 'd-region'])
  })
  test('none: nothing', async () => {
    expect(await readCalendarDealNames(client, viewer, 'none', ids)).toEqual({})
  })
  test('team with no team set: only their own deals', async () => {
    expect(await readCalendarDealNames(client, { id: 'mate', org_id: ORG }, 'team', ids)).toEqual({ 'd-mate': 'Mate deal', 'd-appt': 'Appt deal' })
  })
})
