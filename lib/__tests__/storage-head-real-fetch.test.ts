/**
 * @jest-environment node
 *
 * readStorageHead over real HTTP, with the response split in two the way Next's fetch does it. The faked version of this
 * file could not see that `await reader.cancel()` never came back, which hung every job upload (2026-12-24).
 */
import http from 'http'
import type { AddressInfo } from 'net'

import { cloneResponse } from 'next/dist/server/lib/clone-response'

import { checkStoredUpload, readStorageHead } from '@/lib/storage-head'

const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(5000, 32)])

describe('readStorageHead over real HTTP', () => {
  let server: http.Server
  let url = ''
  let honourRange = true
  let stall = false
  const realFetch = global.fetch
  const kept: Response[] = []

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (stall) return
      const m = /bytes=0-(\d+)/.exec(String(req.headers.range))
      const body = honourRange && m ? PDF.subarray(0, Number(m[1]) + 1) : PDF
      res.writeHead(honourRange ? 206 : 200, { 'content-length': body.length })
      res.end(body)
    })
    await new Promise<void>((r) => server.listen(0, r))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/f`
  })
  afterAll(async () => {
    server.closeAllConnections()
    await new Promise((r) => server.close(r))
  })
  beforeEach(() => {
    honourRange = true
    stall = false
    global.fetch = (async (input: string, init?: RequestInit) => {
      const [mine, other] = cloneResponse(await realFetch(input, init))
      kept.push(other)
      return mine
    }) as typeof fetch
  })
  afterEach(() => {
    global.fetch = realFetch
    kept.length = 0
    jest.restoreAllMocks()
  })

  const admin = () =>
    ({ storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: url }, error: null }) }) } }) as never

  it.each([true, false])('comes back with the first bytes (store honours the range: %s)', async (range) => {
    honourRange = range
    const head = await readStorageHead(admin(), 'b', 'p', 64)
    expect(head).toHaveLength(64)
    expect(Buffer.from(head!).toString('latin1', 0, 5)).toBe('%PDF-')
  }, 4000)

  it('accepts a real PDF', async () => {
    await expect(checkStoredUpload(admin(), 'b', 'p', 'document', 'application/pdf')).resolves.toEqual({ ok: true, mime: 'application/pdf' })
  }, 4000)

  it('gives up on a store that never answers, instead of hanging', async () => {
    stall = true
    jest.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const c = new AbortController()
      setTimeout(() => c.abort(), 50)
      return c.signal
    })
    await expect(checkStoredUpload(admin(), 'b', 'p', 'document', null)).resolves.toEqual({ ok: false, reason: 'unreadable' })
  }, 4000)
})
