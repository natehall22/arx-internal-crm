/**
 * The Directory page for the phone suite. ONE status map feeds the list, the profile's "Now" line and the crew's member rows (as the
 * one status load does on the server), and each profile is built from its own card (never another person's number).
 */
import type { Directory } from '@/lib/directory-db'
import type { TeamProfile } from '@/lib/team-profile'
import type { TeamBoard } from '@/lib/team-board'
import type { TeamStatus } from '@/lib/team-status'

export const HARNESS_DIRECTORY: Directory = {
  customersLink: true,
  failed: [],
  entries: [
    { id: 'staff:u1', kind: 'staff', name: 'Amelia Duren', detail: 'Sales Rep', team: 'Charlotte', phone: '7045550101', email: 'amelia@example.com' },
    { id: 'staff:u2', kind: 'staff', name: 'Christopher Montgomery-Davidson', detail: 'Setter', phone: '7045550102', email: 'a.very.long.email.address.for.testing@exteriors.example.com' },
    { id: 'staff:u3', kind: 'staff', name: 'Jordan Blake', detail: 'Field Tech', phone: null, email: null },
    { id: 'staff:u4', kind: 'staff', name: 'Luis Ortega', detail: 'Field Tech', phone: '7045550108', email: null },
    { id: 'staff:u5', kind: 'staff', name: 'Morgan Lee', detail: 'Operations', phone: '7045550109', email: 'morgan@example.com' },
    { id: 'crew:s1', kind: 'crew', name: 'Peak Crew', detail: 'Luis Ortega', phone: '7045550103', email: null },
    { id: 'sub:s2', kind: 'sub', name: 'Carolina Gutter Works', detail: 'Subcontractor', phone: '7045550107', email: 'office@gutters.example.com' },
    { id: 'supplier:v1', kind: 'supplier', name: 'ABC Supply', detail: 'Joe', phone: '7045550104', email: 'orders@abc.example.com' },
    { id: 'builder:b1:0', kind: 'builder', name: 'Sam Super', detail: 'Pafford Homes · Super · Oak Ridge', phone: '7045550105', email: null, href: '/customers/b1' },
    { id: 'partner:p1', kind: 'partner', name: 'Heather Littrell', detail: 'Littrell Group', phone: null, email: null, note: 'Ask Amelia Duren for the number', noteId: 'staff:u1' },
  ],
}

const status = (tier: TeamStatus['tier'], text: string, tone: TeamStatus['tone'], online = false): TeamStatus => ({ tier, text, tone, online, alert: false })

const STATUS: Record<string, { status: TeamStatus; hours: string | null }> = {
  'staff:u1': { status: status('appointment', 'At appointment · 2:00 PM', 'green', true), hours: '36.0 h' },
  'staff:u2': { status: status('knocking', 'Knocking · last door 4 min ago', 'green'), hours: '22.5 h' },
  'staff:u3': { status: status('on_job', 'On job · Golden Lot 18 · since 7:00 AM', 'green', true), hours: '31.0 h' },
  'staff:u4': { status: status('on_job', 'On job · since 7:00 AM', 'green'), hours: '33.0 h' },
  'staff:u5': { status: status('offline', 'Last seen Mon 4:12 PM', 'muted'), hours: '38.0 h' },
}

/** A field role's page: everyone's contact and status, no hours, and only the lists a field role gets. */
export const HARNESS_FIELD_DIRECTORY: Directory = { customersLink: false, failed: [], entries: HARNESS_DIRECTORY.entries.filter((e) => e.kind === 'staff' || e.kind === 'crew' || e.kind === 'sub') }
/** A setter also gets referral partners (their permission), with numbers another rep holds hidden. */
export const HARNESS_SETTER_DIRECTORY: Directory = { customersLink: false, failed: [], entries: HARNESS_DIRECTORY.entries.filter((e) => e.kind !== 'supplier' && e.kind !== 'builder') }
export const HARNESS_DIRECTORY_STATUSES = STATUS
export const HARNESS_BOARD: TeamBoard = { statuses: STATUS, next: { 'staff:u1': '4:30 PM · Appointment · 1001 Lyerly Ridge Rd NW, Concord NC 28027', 'staff:u4': '1:00 PM · Job 26-0040 roof replacement · 418 Oak Hollow Dr' }, crewNext: { 'staff:u4': 'job' }, idle: ['staff:u2', 'staff:u3'] }
export const HARNESS_FIELD_STATUSES = Object.fromEntries(Object.entries(STATUS).map(([id, s]) => [id, { ...s, hours: null }]))
/** A field role: status without hours, what is next without job names or addresses (their own excepted). */
export const HARNESS_FIELD_BOARD: TeamBoard = { statuses: HARNESS_FIELD_STATUSES, next: { 'staff:u1': '4:30 PM · Appointment', 'staff:u4': '1:00 PM · Job' } }

/** The crew's work today: its card and each member's card show the same rows (one query on the server). */
const crewDay = (field: boolean): TeamProfile['schedule'] => [{ time: '7:00 AM', what: field ? 'Job' : 'Job 26-0040 roof replacement', where: field ? null : '418 Oak Hollow Dr, Kannapolis NC', href: field ? null : '/ops/jobs/j1' }]
const CREW_MEMBERS = ['staff:u3', 'staff:u4']

const CUSTOMERS = ['Ashley Gaines', 'A homeowner with a very long name indeed', 'Brian Okafor', 'Carla Mendes', 'Derek Shah', 'Elena Park', 'Frank Ruiz']

/** The profile the server would send for one card, as `owner` (default), a `field` role, or the signed-in person themselves (`self`). */
export function harnessProfile(id: string, viewer: 'owner' | 'field' | 'self' = 'owner'): TeamProfile {
  const entry = HARNESS_DIRECTORY.entries.find((e) => e.id === id) ?? HARNESS_DIRECTORY.entries[0]
  const field = viewer === 'field'
  const self = viewer === 'self'
  const out: TeamProfile = { entry, self, presence: null, hours: null, schedule: null, numbers: null, deals: null, activity: null, crew: null, admin: null, mine: null }
  if (entry.kind === 'crew') {
    out.schedule = crewDay(field)
    out.crew = { members: CREW_MEMBERS.map((m) => ({ name: HARNESS_DIRECTORY.entries.find((e) => e.id === m)!.name, status: STATUS[m].status, hours: field ? null : STATUS[m].hours })), photos: field ? null : [] }
  }
  if (entry.kind !== 'staff') return out
  out.photo = { url: null, canEdit: !field }
  out.presence = STATUS[entry.id]?.status ?? null
  // A field tech sees no hours, their own included (hours are payroll admins only).
  out.hours = field || (self && entry.detail === 'Field Tech') ? null : (STATUS[entry.id]?.hours ?? null)
  out.schedule = CREW_MEMBERS.includes(entry.id) ? crewDay(field) : entry.id === 'staff:u1' ? [{ time: '2:00 PM', what: 'Appointment', where: field ? null : '1001 Lyerly Ridge Rd NW, Concord NC 28027', href: null }] : []
  if (self) out.mine = { phone: entry.phone ?? '' }
  if (field || self) return out
  out.numbers = { doors: 42, sits: 6, sales: 2 }
  out.deals = { count: CUSTOMERS.length, rows: CUSTOMERS.map((label, i) => ({ label, href: `/opportunities/d${i + 1}` })) }
  out.activity = [{ label: 'Logged a call', at: 'Dec 22, 1:12 PM', href: '/opportunities/d1' }]
  out.admin = { editHref: '/admin/users?edit=u1', resetTwoStep: true, deactivate: true, payHref: '/admin/comp-plans' }
  return out
}

/** A company of `n` staff, for the size walk: one has a clock left running. `statusOff` = the company turned team status off. */
export function harnessTeamOf(n: number, statusOff = false): { directory: Directory; board: TeamBoard } {
  const base = HARNESS_DIRECTORY.entries.filter((e) => e.kind === 'staff')
  const staff = Array.from({ length: n }, (_, i) => ({ ...base[i % base.length], id: `staff:n${i}`, name: i < base.length ? base[i].name : `${base[i % base.length].name.split(' ')[0]} ${String.fromCharCode(65 + (i % 26))}.` }))
  const statuses = Object.fromEntries(staff.map((e, i) => [e.id, STATUS[`staff:u${(i % base.length) + 1}`]]))
  if (n > 2) statuses['staff:n3'] = { status: { tier: 'on_job', text: 'Clocked in 14h — forgot to clock out?', tone: 'red', online: false, alert: true }, hours: '48.5 h' }
  return { directory: { customersLink: true, failed: [], entries: [...staff, ...HARNESS_DIRECTORY.entries.filter((e) => e.kind !== 'staff')] }, board: { statuses: statusOff ? {} : statuses, next: {} } }
}
