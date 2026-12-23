/** The printed task list: the Whose filter returns only that person's tasks, and private ones stay with their people. */
import { loadPrintableTasks, parsePrintFilter } from '@/lib/reminder-print'
import { createFakeDb } from '@/lib/test-helpers/fake-db'


const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [ORG, OWNER, EVAN, TESTER] = [1, 2, 3, 4].map(uuid)

const task = (n: number, assignee: string, body: string, extra: object = {}) =>
  ({ id: uuid(n), org_id: ORG, assignee_user_id: assignee, created_by: assignee, body, due_on: '2026-11-20', done_at: null, is_private: null, visible_user_ids: null, ...extra })

const db = () =>
  createFakeDb({
    users: [{ id: OWNER, org_id: ORG, full_name: 'Owner' }, { id: EVAN, org_id: ORG, full_name: 'Evan' }, { id: TESTER, org_id: ORG, full_name: 'Tester' }],
    reminders: [
      task(10, EVAN, 'Evan task'),
      task(11, TESTER, 'Tester task'),
      task(12, OWNER, 'Owner task'),
      task(13, TESTER, 'Tester private', { is_private: true }),
      task(14, TESTER, 'Shared with owner', { is_private: true, visible_user_ids: [OWNER] }),
    ],
    production_jobs: [], customers: [], properties: [], referral_partners: [],
  })

const load = async (who: string, seesAll = true) => {
  const { rows } = await loadPrintableTasks(db().client as never, ORG, { id: OWNER, seesAll, thread: {} as never }, parsePrintFilter({ who }), '2026-11-20')
  return rows.map((r) => r.body).sort()
}

test('one person = only the tasks assigned to them', async () => {
  expect(await load(EVAN)).toEqual(['Evan task'])
})

test("Everyone: another person's private task shows only when the viewer is listed on it", async () => {
  expect(await load('all')).toEqual(['Evan task', 'Owner task', 'Shared with owner', 'Tester task'])
})
