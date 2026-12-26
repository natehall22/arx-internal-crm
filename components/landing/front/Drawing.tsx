/**
 * One drawing per trade for the opening card, each of something the product shows: route order (Visits board), visits by
 * month (package editor), the Day view's column per tech with the Emergency badge, the Developments lot grid, roof measure.
 * Plain SVG. Parts marked s.pop / s.stroke play once when the trade is picked (front.module.css); still under reduced motion.
 */
import type { CSSProperties } from 'react'
import type { TradeId } from './copy'
import s from './front.module.css'

// on the dark panel
const INK = '#f2f0eb'
const DARK = '#141414'
const LINE = '#8c8c88'
const PALE = '#2c2c29'
const OFF = '#141413'
const GOLD = '#e2bf73'

const at = (seconds: number) => ({ '--d': `${seconds}s` }) as CSSProperties

function Route() {
  const stops = [['8:00', 'Larkspur'], ['9:15', 'Fern'], ['10:30', 'Cole'], ['1:00', 'Birch']]
  return (
    <>
      <path className={s.stroke} pathLength={1} d="M38 56H260" stroke={INK} strokeWidth={3} fill="none" />
      {stops.map(([time, name], i) => (
        <g key={name} className={s.pop} style={at(i * 0.18)}>
          <text x={38 + i * 74} y={22} textAnchor="middle">{time}</text>
          <circle cx={38 + i * 74} cy={56} r={18} fill={i === 0 ? INK : i === 1 ? GOLD : OFF} stroke={INK} strokeWidth={2} />
          <text x={38 + i * 74} y={61} textAnchor="middle" fontWeight={700} fill={i < 2 ? DARK : INK}>{i + 1}</text>
          <text x={38 + i * 74} y={96} textAnchor="middle" fontWeight={i === 1 ? 700 : 400}>{name}</text>
        </g>
      ))}
    </>
  )
}

function Months() {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return (
    <>
      {months.map((m, i) => {
        const x = (i % 6) * 50.6
        const y = Math.floor(i / 6) * 58
        const visit = i % 3 === 2
        return (
          <g key={m}>
            <rect x={x + 1} y={y + 1} width={45} height={50} rx={7} fill={OFF} stroke="#4a4a46" />
            {visit ? <rect className={s.pop} style={at((i - 2) * 0.06)} x={x + 1} y={y + 1} width={45} height={50} rx={7} fill={GOLD} /> : null}
            <text x={x + 23.5} y={y + 21} textAnchor="middle" fill={visit ? DARK : INK}>{m}</text>
            {visit ? <text className={s.pop} style={at((i - 2) * 0.06)} x={x + 23.5} y={y + 42} textAnchor="middle" fontWeight={700} fill={DARK}>1</text> : null}
          </g>
        )
      })}
    </>
  )
}

function Block({ x, y, top, bottom, red }: { x: number; y: number; top: string; bottom: string; red?: boolean }) {
  return (
    <g className={red ? s.drop : undefined}>
      <rect x={x} y={y} width={95} height={40} rx={7} fill={red ? '#b3261e' : PALE} />
      <text x={x + 8} y={y + 17} fontWeight={700} fill={red ? '#fff' : INK}>{top}</text>
      <text x={x + 8} y={y + 33} fill={red ? '#fff' : INK}>{bottom}</text>
    </g>
  )
}

function DayBoard() {
  return (
    <>
      {['Tech A', 'Tech B', 'Tech C'].map((tech, i) => (
        <g key={tech}>
          <text x={i * 102 + 2} y={14} fontWeight={700}>{tech}</text>
          <path d={`M${i * 102} 21h95`} stroke={INK} strokeWidth={1.5} />
        </g>
      ))}
      <Block x={0} y={26} top="8–10" bottom="Dunn" />
      <Block x={0} y={70} top="3–5" bottom="Hunt" />
      <Block x={204} y={26} top="1–3" bottom="Vega" />
      <Block x={102} y={26} top="Emergency" bottom="10–12 Lopez" red />
    </>
  )
}

function Lots() {
  const lots: [number, string, string][] = [
    [5, 'Invoiced', PALE], [6, 'Invoiced', PALE], [7, 'Paid', '#1f3d2c'], [8, 'Invoiced', PALE],
    [9, 'In progress', '#4a3f24'], [10, 'Scheduled', OFF], [11, 'In progress', '#4a3f24'], [12, 'In progress', GOLD],
  ]
  return (
    <>
      {lots.map(([n, stage, fill], i) => {
        const x = (i % 4) * 80
        const y = Math.floor(i / 4) * 57
        return (
          <g key={n} className={s.pop} style={at(i * 0.07)}>
            <rect x={x + 1} y={y + 1} width={77} height={52} rx={7} fill={fill} stroke={n === 12 ? INK : '#55544f'} strokeWidth={n === 12 ? 2.5 : 1} />
            <text x={x + 39.5} y={y + 22} textAnchor="middle" fontWeight={700} fill={n === 12 ? DARK : INK}>Lot {n}</text>
            <text x={x + 39.5} y={y + 42} textAnchor="middle" fill={n === 12 ? DARK : INK}>{stage}</text>
          </g>
        )
      })}
    </>
  )
}

/** A hip roof seen from above, to the sample's proportions: 14.9 squares at 8/12, 13 ft of ridge, 91 ft of hips. */
function Roof() {
  return (
    <>
      <path className={s.stroke} pathLength={1} d="M6 4H156V108H6Z" fill={PALE} stroke={INK} strokeWidth={2} />
      <path className={s.stroke} style={at(0.25)} pathLength={1} d="M6 4L58 56L6 108M156 4L104 56L156 108" fill="none" stroke={INK} strokeWidth={2} />
      <path className={s.stroke} style={at(0.5)} pathLength={1} d="M58 56H104" stroke={GOLD} strokeWidth={6} />
      <g className={s.pop} style={at(0.55)}>
        <path d="M84 52L176 26M132 82L176 82" stroke={LINE} fill="none" />
        <text x={180} y={31} fontWeight={700}>Ridge 13 ft</text>
        <text x={180} y={87} fontWeight={700}>Hips 91 ft</text>
      </g>
    </>
  )
}

const DRAWINGS: Record<TradeId, { say: string; width: number; Art: () => JSX.Element }> = {
  lawn: { say: 'Four stops in route order: Larkspur, Fern, Cole, Birch', width: 300, Art: Route },
  cleaning: { say: 'Visits by month: March, June, September and December', width: 300, Art: Months },
  service: { say: 'Day view by tech, with an emergency from 10 to 12 for Tech B', width: 300, Art: DayBoard },
  builder: { say: 'Lots 5 to 12, each with its stage', width: 318, Art: Lots },
  roofing: { say: 'Measured roof outline with ridge and hips', width: 280, Art: Roof },
}

export default function Drawing({ id }: { id: TradeId }) {
  const { say, width, Art } = DRAWINGS[id]
  return (
    <svg className={s.draw} viewBox={`0 0 ${width} 112`} role="img" aria-label={say}>
      <Art />
    </svg>
  )
}
