/** The Team page for the phone suite: cards, their status and one opened profile (with every section). */
import type { Directory } from '@/lib/directory-db'
import type { TeamProfile } from '@/lib/team-profile'

export const HARNESS_DIRECTORY: Directory = {
  customersLink: true,
  failed: [],
  entries: [
    { id: 'staff:u1', kind: 'staff', name: 'Amelia Duren', detail: 'Sales Rep', team: 'Charlotte', phone: '7045550101', email: 'amelia@example.com' },
    { id: 'staff:u2', kind: 'staff', name: 'Christopher Montgomery-Davidson', detail: 'Setter', phone: '7045550102', email: 'a.very.long.email.address.for.testing@exteriors.example.com' },
    { id: 'staff:u3', kind: 'staff', name: 'Jordan Blake', detail: 'Field Tech', phone: null, email: null },
    { id: 'crew:s1', kind: 'crew', name: 'Peak Crew', detail: 'Luis Ortega', phone: '7045550103', email: null },
    { id: 'sub:s2', kind: 'sub', name: 'Carolina Gutter Works', detail: 'Subcontractor', phone: '7045550107', email: 'office@gutters.example.com' },
    { id: 'supplier:v1', kind: 'supplier', name: 'ABC Supply', detail: 'Joe', phone: '7045550104', email: 'orders@abc.example.com' },
    { id: 'builder:b1:0', kind: 'builder', name: 'Sam Super', detail: 'Pafford Homes · Super · Oak Ridge', phone: '7045550105', email: null, href: '/customers/b1' },
    { id: 'partner:p1', kind: 'partner', name: 'Heather Littrell', detail: 'Littrell Group', phone: null, email: null, note: 'Ask Amelia Duren for the number' },
  ],
}

export const HARNESS_DIRECTORY_STATUSES = {
  'staff:u1': { status: { tier: 'appointment' as const, text: 'At appointment · 2:00 PM', tone: 'blue' as const, online: true, alert: false }, hours: '36.0 h' },
  'staff:u2': { status: { tier: 'knocking' as const, text: 'Knocking · last door 4 min ago', tone: 'green' as const, online: false, alert: false }, hours: null },
}

export const HARNESS_PROFILE: TeamProfile = {
  entry: HARNESS_DIRECTORY.entries[0],
  self: false,
  presence: HARNESS_DIRECTORY_STATUSES['staff:u1'].status,
  schedule: [
    { time: '10:00 AM', what: 'Appointment', where: '1001 Lyerly Ridge Rd NW, Concord NC 28027', href: null },
    { time: 'Today', what: 'Job 26-0040 roof replacement', where: '418 Oak Hollow Dr, Kannapolis NC', href: '/ops/jobs/j1' },
  ],
  numbers: { doors: 42, sits: 6, sales: 2 },
  deals: { count: 7, rows: [{ label: 'Ashley Gaines', href: '/opportunities/d1' }, { label: 'A homeowner with a very long name indeed', href: '/opportunities/d2' }] },
  activity: [{ label: 'Logged a call', at: 'Dec 22, 1:12 PM', href: '/opportunities/d1' }],
  crew: null,
  admin: { editHref: '/admin/users?edit=u1', resetTwoStep: true, deactivate: true, payHref: '/admin/comp-plans' },
  mine: null,
}
