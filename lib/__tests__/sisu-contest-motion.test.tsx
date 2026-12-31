/** @jest-environment node */
/**
 * KR-99: the Sisu contest board and prize store use the shared motion pieces (no stand-in). Every count counts on every open;
 * the server HTML carries the real values; only the board's rank order is remembered.
 */
import fs from 'fs'
import path from 'path'
import { renderToStaticMarkup } from 'react-dom/server'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
  usePathname: () => '/sisu/contests/c1',
  useSearchParams: () => new URLSearchParams(),
  notFound: jest.fn(),
  redirect: jest.fn(),
}))

import ContestBoardClient from '@/components/sisu/ContestBoardClient'
import StoreClient from '@/components/sisu/StoreClient'
import { HARNESS_SISU_CONTEST, HARNESS_SISU_STORE } from '@/e2e/fixtures'

const root = path.join(__dirname, '../..')
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8')
type BoardInitial = React.ComponentProps<typeof ContestBoardClient>['initial']
type StoreInitial = React.ComponentProps<typeof StoreClient>['initial']

describe('Sisu contest board motion (KR-99)', () => {
  it('the stand-in is gone; the shared pieces are imported directly', () => {
    expect(fs.existsSync(path.join(root, 'components/sisu/contest-motion.tsx'))).toBe(false)
    // The contest board's numbers are drawn by the shared Sisu pieces.
    expect(read('components/sisu/ContestBoardClient.tsx')).not.toContain('contest-motion')
    for (const f of ['components/sisu/look/pieces.tsx', 'components/sisu/StoreClient.tsx']) {
      expect(read(f)).toContain("from '@/components/ui/count-to'")
      expect(read(f)).not.toContain('contest-motion')
    }
    expect(read('components/sisu/ContestBoardClient.tsx')).toContain("from '@/components/ui/use-rank-slide'")
  })
  it('no page wraps a memory provider or passes a prefix (nothing about counts is remembered)', () => {
    for (const f of ['app/sisu/contests/[id]/page.tsx', 'app/sisu/store/page.tsx']) {
      expect(read(f)).not.toContain('MotionMemoryProvider')
      expect(read(f)).not.toContain('memoryPrefix')
    }
  })
  it('every board row shows its real value in the HTML, held until mounted', () => {
    const html = renderToStaticMarkup(<ContestBoardClient contestId="c1" initial={HARNESS_SISU_CONTEST as unknown as BoardInitial} />)
    for (const v of ['41', '38', '22']) expect(html).toContain(`>${v}<`)
    expect(html).toContain('count-pre')
  })
  it('store points show their real value', () => {
    expect(renderToStaticMarkup(<StoreClient initial={HARNESS_SISU_STORE as unknown as StoreInitial} />)).toContain('>440<')
  })
})
