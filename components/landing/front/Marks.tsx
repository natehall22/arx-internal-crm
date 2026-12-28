/** What is drawn on three of the opening pictures, under the gold line: the roof's measurements, and which half has been washed. */
import type { ReactNode } from 'react'
import type { TradeId } from './copy'
import s from './front.module.css'

/** A measured edge: a line with an end mark at each end, and its length beside it. */
const Edge = ({ from: [ax, ay], to: [bx, by], at: [x, y], children }: { from: [number, number]; to: [number, number]; at: [number, number]; children: string }) => {
  const length = Math.hypot(bx - ax, by - ay)
  const [nx, ny] = [((ay - by) / length) * 15, ((bx - ax) / length) * 15]
  return (
    <>
      <path d={`M${ax} ${ay}L${bx} ${by}M${ax - nx} ${ay - ny}l${nx * 2} ${ny * 2}M${bx - nx} ${by - ny}l${nx * 2} ${ny * 2}`} />
      <text x={x} y={y} textAnchor="middle">{children}</text>
    </>
  )
}

const MARKS: Partial<Record<TradeId, ReactNode>> = {
  roofing: (
    <>
      <path className={s.slope} d="M620 508L1146 384L1104 470L958 802L408 944Z" />
      <g data-edges="">
        <Edge from={[440, 1078]} to={[985, 936]} at={[735, 1090]}>32 ft</Edge>
        <Edge from={[190, 545]} to={[348, 985]} at={[196, 800]}>26 ft</Edge>
      </g>
      <text className={s.squares} x={868} y={634} textAnchor="middle">4.4 squares</text>
      <text x={858} y={712} textAnchor="middle">6/12 pitch</text>
      <text className={s.squares} x={500} y={1215} textAnchor="middle">Whole roof: 18 squares</text>
    </>
  ),
  cleaning: (
    <>
      <text className={s.squares} x={560} y={215} textAnchor="middle">Before</text>
      <text className={s.squares} x={1010} y={96} textAnchor="middle">After</text>
    </>
  ),
}

export default function Marks({ id }: { id: TradeId }) {
  const marks = MARKS[id]
  return marks ? <svg className={s.marks} viewBox="0 0 1920 1500" aria-hidden="true">{marks}</svg> : null
}
