/**
 * One drawing per trade, each of something the product shows: route order (Visits board), visits by month (package editor),
 * the Day view's column per tech with Not assigned and the Emergency badge, the Developments lot grid, roof measure.
 * Two layouts of the same facts: a low one for a phone and a tall one that fills the desktop panel.
 * s.pop / s.stroke / s.drop play once when the trade is picked; on desktop one s.live* part then repeats every 6 seconds
 * (front.module.css). All of it is still under reduced motion.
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
const WARM = '#4a3f24'
const RED = '#b3261e'

const at = (seconds: number) => ({ '--d': `${seconds}s` }) as CSSProperties
type Art = () => JSX.Element

const STOPS = [['8:00', 'Larkspur'], ['9:15', 'Fern'], ['10:30', 'Cole'], ['1:00', 'Birch']]
const stopFill = (i: number) => (i === 0 ? INK : i === 1 ? GOLD : OFF)

function RouteLow() {
  return (
    <>
      <path className={s.stroke} pathLength={1} d="M38 56H260" stroke={INK} strokeWidth={3} fill="none" />
      {STOPS.map(([time, name], i) => (
        <g key={name} className={s.pop} style={at(i * 0.18)}>
          <text x={38 + i * 74} y={22} textAnchor="middle">{time}</text>
          <circle cx={38 + i * 74} cy={56} r={18} fill={stopFill(i)} stroke={INK} strokeWidth={2} />
          <text x={38 + i * 74} y={61} textAnchor="middle" fontWeight={700} fill={i < 2 ? DARK : INK}>{i + 1}</text>
          <text x={38 + i * 74} y={96} textAnchor="middle" fontWeight={i === 1 ? 700 : 400}>{name}</text>
        </g>
      ))}
    </>
  )
}

function RouteTall() {
  return (
    <>
      <path className={s.stroke} pathLength={1} d="M50 32V227" stroke={INK} strokeWidth={3} fill="none" />
      {STOPS.map(([time, name], i) => {
        const y = 32 + i * 65
        return (
          <g key={name} className={s.pop} style={at(i * 0.18)}>
            <circle cx={50} cy={y} r={21} fill={stopFill(i)} stroke={INK} strokeWidth={2} />
            <text x={50} y={y + 5} textAnchor="middle" fontSize={14} fontWeight={700} fill={i < 2 ? DARK : INK}>{i + 1}</text>
            <text x={92} y={y - 3} fontSize={16} fontWeight={700}>{name}</text>
            <text x={92} y={y + 15} fill="#c9c6c0">{time}</text>
            <path d={`M92 ${y + 30}H316`} stroke="#34332f" />
          </g>
        )
      })}
      {/* the crew moves on to the next stop */}
      <circle className={s.liveDot} cx={50} cy={97} r={27} fill="none" stroke={GOLD} strokeWidth={3.5} />
    </>
  )
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function Months({ cols, w, h, stepX, stepY }: { cols: number; w: number; h: number; stepX: number; stepY: number }) {
  return (
    <>
      {MONTHS.map((m, i) => {
        const x = (i % cols) * stepX + 1
        const y = Math.floor(i / cols) * stepY + 1
        const visit = i % 3 === 2
        return (
          <g key={m}>
            <rect x={x} y={y} width={w} height={h} rx={7} fill={OFF} stroke="#4a4a46" />
            {visit ? <rect className={s.pop} style={at((i - 2) * 0.06)} x={x} y={y} width={w} height={h} rx={7} fill={GOLD} /> : null}
            <text x={x + w / 2} y={y + h * 0.42} textAnchor="middle" fill={visit ? DARK : INK}>{m}</text>
            {visit ? <text className={s.pop} style={at((i - 2) * 0.06)} x={x + w / 2} y={y + h * 0.82} textAnchor="middle" fontWeight={700} fill={DARK}>{cols === 3 ? '1 visit' : '1'}</text> : null}
          </g>
        )
      })}
    </>
  )
}
const MonthsLow: Art = () => <Months cols={6} w={45} h={50} stepX={50.6} stepY={58} />
/** Tall: three across. The next visit (June) is softly picked out. */
const MonthsTall: Art = () => (
  <>
    <Months cols={3} w={100} h={57} stepX={108} stepY={67} />
    <rect className={s.liveRing} x={217} y={68} width={100} height={57} rx={7} fill="none" stroke={INK} strokeWidth={4} />
  </>
)

function Block({ x, y, w, h, top, bottom, more, red }: { x: number; y: number; w: number; h: number; top: string; bottom: string; more?: string; red?: boolean }) {
  const fill = red ? '#fff' : INK
  return (
    <g className={red ? s.drop : undefined}>
      <rect x={x} y={y} width={w} height={h} rx={7} fill={red ? RED : PALE} />
      <text x={x + 8} y={y + 17} fontWeight={700} fill={fill}>{top}</text>
      <text x={x + 8} y={y + 33} fill={fill}>{bottom}</text>
      {more ? <text x={x + 8} y={y + 49} fill={red ? '#fff' : '#c9c6c0'}>{more}</text> : null}
    </g>
  )
}

function Techs({ step, w, hours }: { step: number; w: number; hours?: boolean }) {
  return (
    <>
      {['Tech A', 'Tech B', 'Tech C'].map((tech, i) => (
        <g key={tech}>
          <text x={i * step + 2} y={14} fontWeight={700}>{tech}</text>
          {hours ? <text x={i * step + w - 2} y={14} textAnchor="end" fill="#c9c6c0">{i === 0 ? '4 h' : '2 h'}</text> : null}
          <path d={`M${i * step} 21h${w}`} stroke={INK} strokeWidth={1.5} />
        </g>
      ))}
    </>
  )
}

function DayLow() {
  return (
    <>
      <Techs step={102} w={95} />
      <Block x={0} y={26} w={95} h={40} top="8–10" bottom="Dunn" />
      <Block x={0} y={70} w={95} h={40} top="3–5" bottom="Hunt" />
      <Block x={204} y={26} w={95} h={40} top="1–3" bottom="Vega" />
      <Block x={102} y={26} w={95} h={40} top="Emergency" bottom="10–12 Lopez" red />
    </>
  )
}

function DayTall() {
  return (
    <>
      <Techs step={110} w={100} hours />
      <Block x={0} y={28} w={100} h={60} top="8–10" bottom="Dunn" more="Tune-up" />
      <Block x={0} y={94} w={100} h={60} top="3–5" bottom="Hunt" more="Drain" />
      <Block x={220} y={28} w={100} h={60} top="1–3" bottom="Vega" more="AC repair" />
      <Block x={110} y={28} w={100} h={108} top="Emergency" bottom="10–12 Lopez" more="No heat" red />
      {/* the tech taps "On my way" */}
      <g className={s.liveIn}>
        <rect x={117} y={102} width={86} height={24} rx={12} fill="#fff" />
        <text x={160} y={118} textAnchor="middle" fontWeight={700} fill={DARK}>On my way</text>
      </g>
      <g className={s.pop} style={at(0.3)}>
        <rect x={1} y={180} width={318} height={76} rx={9} fill="none" stroke={LINE} strokeDasharray="5 4" />
        <text x={12} y={200} fill="#c9c6c0">Not assigned</text>
        <rect x={10} y={209} width={300} height={39} rx={7} fill={PALE} />
        <text x={20} y={233}><tspan fontWeight={700}>Navarro</tspan> · water heater</text>
      </g>
    </>
  )
}

const LOTS: [number, string, string][] = [
  [5, 'Invoiced', PALE], [6, 'Invoiced', PALE], [7, 'Paid', '#1f3d2c'], [8, 'Invoiced', PALE],
  [9, 'In progress', WARM], [10, 'Scheduled', OFF], [11, 'In progress', WARM], [12, 'In progress', GOLD],
]

/** Tall cells carry a little house, filled as far as the lot has got. */
function House({ x, y, stage, lit }: { x: number; y: number; stage: string; lit: boolean }) {
  const built = stage === 'Paid' || stage === 'Invoiced'
  const ink = lit ? DARK : INK
  return (
    <g fill="none" stroke={ink} strokeWidth={2} strokeDasharray={stage === 'Scheduled' ? '4 3' : undefined}>
      <path d={`M${x} ${y + 24}V${y + 50}H${x + 40}V${y + 24}`} fill={built ? LINE : 'none'} />
      <path d={`M${x - 5} ${y + 26}L${x + 20} ${y + 6}L${x + 45} ${y + 26}`} />
      {stage === 'In progress' ? <path d={`M${x + 10} ${y + 50}V${y + 24}M${x + 20} ${y + 50}V${y + 24}M${x + 30} ${y + 50}V${y + 24}`} /> : null}
    </g>
  )
}

function Lots({ tall }: { tall?: boolean }) {
  const w = tall ? 77 : 86
  const h = tall ? 124 : 52
  return (
    <>
      {LOTS.map(([n, stage, fill], i) => {
        const x = (i % 4) * (w + 4)
        const y = Math.floor(i / 4) * (h + (tall ? 10 : 5))
        const lit = n === 12
        const ink = lit ? DARK : INK
        return (
          <g key={n} className={s.pop} style={at(i * 0.07)}>
            <rect x={x + 1} y={y + 1} width={w - (tall ? 1 : 0)} height={h} rx={7} fill={fill} stroke={lit ? INK : '#55544f'} strokeWidth={lit ? 2.5 : 1} />
            <text x={x + 1 + w / 2} y={y + 22} textAnchor="middle" fontWeight={700} fill={ink}>Lot {n}</text>
            {tall ? <House x={x + w / 2 - 19} y={y + 30} stage={stage} lit={lit} /> : null}
            <text x={x + 1 + w / 2} y={y + (tall ? 106 : 42)} textAnchor="middle" fontSize={tall ? undefined : 13.5} fill={ink}>{stage}</text>
          </g>
        )
      })}
      {tall ? (
        // Lot 10 starts
        <g className={s.liveIn}>
          <rect x={w + 5} y={h + 11} width={w - 1} height={h} rx={7} fill={WARM} stroke={GOLD} strokeWidth={2} />
          <text x={w + 5 + w / 2} y={h + 32} textAnchor="middle" fontWeight={700}>Lot 10</text>
          <House x={w + 5 + w / 2 - 20} y={h + 40} stage="In progress" lit={false} />
          <text x={w + 5 + w / 2} y={h + 116} textAnchor="middle">In progress</text>
        </g>
      ) : null}
    </>
  )
}

/** A hip roof seen from above, to the sample's proportions: 14.9 squares at 8/12, 13 ft of ridge, 91 ft of hips. */
function RoofLow() {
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

function RoofTall() {
  const hips = 'M10 10L114 114L10 218M310 10L206 114L310 218'
  return (
    <>
      <path className={s.stroke} pathLength={1} d="M10 10H310V218H10Z" fill={PALE} stroke={INK} strokeWidth={2} />
      <path className={s.stroke} style={at(0.25)} pathLength={1} d={hips} fill="none" stroke={INK} strokeWidth={2} />
      <path className={s.stroke} style={at(0.5)} pathLength={1} d="M114 114H206" stroke={GOLD} strokeWidth={7} />
      {/* the measured lines trace */}
      {['M10 10L114 114H206L310 10', 'M10 218L114 114H206L310 218'].map((d) => (
        <path key={d} className={s.liveTrace} pathLength={1} d={d} fill="none" stroke={GOLD} strokeWidth={5} strokeLinecap="round" />
      ))}
      <g className={s.pop} style={at(0.55)} fontWeight={700} textAnchor="middle">
        <text x={160} y={102}>Ridge 13 ft</text>
        <text x={160} y={46}>Hips 91 ft</text>
        <text x={160} y={196}>Pitch 8/12</text>
        <text x={160} y={246} fontSize={14}>14.9 squares</text>
      </g>
    </>
  )
}

const LotsLow: Art = () => <Lots />
const LotsTall: Art = () => <Lots tall />

const DRAWINGS: Record<TradeId, { say: string; low: [number, Art]; tall: Art }> = {
  lawn: { say: 'Four stops in route order: Larkspur, Fern, Cole, Birch', low: [300, RouteLow], tall: RouteTall },
  cleaning: { say: 'Visits by month: March, June, September and December', low: [300, MonthsLow], tall: MonthsTall },
  service: { say: 'Day view by tech, with an emergency from 10 to 12 for Tech B', low: [300, DayLow], tall: DayTall },
  builder: { say: 'Lots 5 to 12, each with its stage', low: [358, LotsLow], tall: LotsTall },
  roofing: { say: 'Measured roof outline with ridge and hips', low: [280, RoofLow], tall: RoofTall },
}

export default function Drawing({ id }: { id: TradeId }) {
  const { say, low: [width, Low], tall: Tall } = DRAWINGS[id]
  return (
    <>
      <svg className={s.draw} viewBox={`0 0 ${width} 112`} role="img" aria-label={say}>
        <Low />
      </svg>
      <svg className={s.drawTall} viewBox="0 0 320 260" role="img" aria-label={say}>
        <Tall />
      </svg>
    </>
  )
}
