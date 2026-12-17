/** @jest-environment node */
/**
 * KR-99: the Sisu contest board and prize store use the shared motion pieces (no stand-in). The server HTML draws the number
 * the browser counts from: only the viewer's OWN board count and the store's points are remembered; every other board row
 * shows its real value (a key per row would fill the motion cookie).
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
import { MotionMemoryProvider } from '@/components/ui/count-to'
import { motionKey } from '@/lib/count-motion'
import { HARNESS_SISU_CONTEST, HARNESS_SISU_STORE } from '@/e2e/fixtures'

const root = path.join(__dirname, '../..')
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8')
const withMemory = (initial: Record<string, number>, node: React.ReactElement) => (
  <MotionMemoryProvider userId="u1" initial={Object.fromEntries(Object.entries(initial).map(([k, v]) => [motionKey(k), v]))}>{node}</MotionMemoryProvider>
)
type BoardInitial = React.ComponentProps<typeof ContestBoardClient>['initial']
type StoreInitial = React.ComponentProps<typeof StoreClient>['initial']

describe('Sisu contest board motion (KR-99)', () => {
  it('the stand-in is gone; the shared pieces are imported directly', () => {
    expect(fs.existsSync(path.join(root, 'components/sisu/contest-motion.tsx'))).toBe(false)
    for (const f of ['components/sisu/ContestBoardClient.tsx', 'components/sisu/StoreClient.tsx']) {
      expect(read(f)).toContain("from '@/components/ui/count-to'")
      expect(read(f)).not.toContain('contest-motion')
    }
    expect(read('components/sisu/ContestBoardClient.tsx')).toContain("from '@/components/ui/use-rank-slide'")
  })
  it('each page has its own provider and prefix', () => {
    const board = read('app/sisu/contests/[id]/page.tsx')
    const store = read('app/sisu/store/page.tsx')
    expect(board).toMatch(/<MotionMemoryProvider userId=\{profile\.id\} initial=\{motionStartFor\(profile\.id\)\}>/)
    expect(store).toMatch(/<MotionMemoryProvider userId=\{profile\.id\} initial=\{motionStartFor\(profile\.id\)\}>/)
    expect(board).toContain('memoryPrefix="sisu-contest"')
    expect(store).toContain('memoryPrefix="sisu-store"')
  })
  it('your own count starts from what you last saw; other rows show their real value', () => {
    const html = renderToStaticMarkup(withMemory(
      { 'sisu-contest:c1:me': 30, 'sisu-contest:c1:u2': 5 },
      <ContestBoardClient contestId="c1" memoryPrefix="sisu-contest" initial={HARNESS_SISU_CONTEST as unknown as BoardInitial} />,
    ))
    expect(html).toContain('>30<') // Riley (you): remembered 30, counts to 38 in the browser
    expect(html).not.toContain('>38<')
    expect(html).toContain('>41<') // another rep: never remembered, real value
    expect(html).not.toContain('>5<')
  })
  it('without memory every count is its real value (never a false 0)', () => {
    const html = renderToStaticMarkup(<ContestBoardClient contestId="c1" initial={HARNESS_SISU_CONTEST as unknown as BoardInitial} />)
    for (const v of ['41', '38', '22']) expect(html).toContain(`>${v}<`)
  })
  it('store points count from the last look under the store prefix', () => {
    const html = renderToStaticMarkup(withMemory({ 'sisu-store:points': 400 }, <StoreClient memoryPrefix="sisu-store" initial={HARNESS_SISU_STORE as unknown as StoreInitial} />))
    expect(html).toContain('>400<')
    const plain = renderToStaticMarkup(<StoreClient initial={HARNESS_SISU_STORE as unknown as StoreInitial} />)
    expect(plain).toContain('>440<')
  })
})
