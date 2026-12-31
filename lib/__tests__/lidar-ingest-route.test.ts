/** @jest-environment node */
import { POST } from '@/app/api/cron/lidar-ingest/route'
import { packIndex } from '@/lib/lidar/ingest-queue'
import { NC_LIDAR_DATASETS } from '@/lib/lidar/sources'

const files = new Map<string, Buffer>()
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    storage: {
      from: () => ({
        download: async (path: string) => {
          const body = files.get(path)
          return body ? { data: { arrayBuffer: async () => body }, error: null } : { data: null, error: { message: 'not found' } }
        },
        upload: async (path: string, body: Buffer) => { files.set(path, body); return { error: null } },
      }),
    },
  }),
}))

const cab = NC_LIDAR_DATASETS.find((d) => d.county === 'Cabarrus')!
const tile = { name: 'A', bbox: [-80.6, 35.3, -80.59, 35.31] as [number, number, number, number], href: `${cab.baseUrl}/LAZ/A.laz` }
const call = (body: unknown, secret = 's') =>
  POST(new Request('http://localhost/api/cron/lidar-ingest', { method: 'POST', headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify(body) }))

describe('lidar cron route: county index hand-off', () => {
  beforeAll(() => { process.env.CRON_SECRET = 's' })
  beforeEach(() => files.clear())

  it('saves a good list', async () => {
    expect((await call({ action: 'index', workunit: cab.workunit, gz: packIndex([tile]) })).status).toBe(200)
    expect(Array.from(files.keys())).toEqual([`_index/${cab.workunit}.json.gz`])
  })

  it.each([
    ['a foreign href', { workunit: cab.workunit, gz: packIndex([{ ...tile, href: 'https://evil.example/A.laz' }]) }],
    ['an unknown county', { workunit: '../secrets', gz: packIndex([tile]) }],
    ['an empty list', { workunit: cab.workunit, gz: packIndex([]) }],
  ])('refuses %s', async (_n, body) => {
    expect((await call({ action: 'index', ...body })).status).toBe(422)
    expect(files.size).toBe(0)
  })

  it('needs the cron secret', async () => {
    expect((await call({ action: 'index', workunit: cab.workunit, gz: packIndex([tile]) }, 'wrong')).status).toBe(401)
    expect(files.size).toBe(0)
  })
})
