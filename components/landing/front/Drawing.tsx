/**
 * One drawing per trade, each of something the product shows: route order (Visits board), visits by month (package editor),
 * the Day view's column per tech with Not assigned and the Emergency badge, the Developments lot grid, roof measure.
 * Two layouts of the same facts: a low one for a short phone, and a tall one (320 wide; its height H is 260 on a desktop,
 * 212 on a tall phone, so the words come out about 20px and 16px).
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
type Art = (p: { H: number }) => JSX.Element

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

function RouteTall({ H }: { H: number }) {
  const step = H / 4
  const top = step / 2
  return (
    <>
      <path className={s.stroke} pathLength={1} d={`M50 ${top}V${top + 3 * step}`} stroke={INK} strokeWidth={3} fill="none" />
      {STOPS.map(([time, name], i) => {
        const y = top + i * step
        return (
          <g key={name} className={s.pop} style={at(i * 0.18)}>
            <circle cx={50} cy={y} r={step * 0.32} fill={stopFill(i)} stroke={INK} strokeWidth={2} />
            <text x={50} y={y + 5} textAnchor="middle" fontWeight={700} fill={i < 2 ? DARK : INK}>{i + 1}</text>
            <text x={92} y={y - 3} fontSize="1.4em" fontWeight={700}>{name}</text>
            <text x={92} y={y + 16} fill="#c9c6c0">{time}</text>
            <path d={`M92 ${y + step * 0.46}H316`} stroke="#34332f" />
          </g>
        )
      })}
      {/* where the crew is now: stop 2, pulsing in place */}
      <circle className={s.liveRing} cx={50} cy={top + step} r={step * 0.42} fill="none" stroke={GOLD} strokeWidth={3.5} />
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
const MonthsLow = () => <Months cols={6} w={45} h={50} stepX={50.6} stepY={58} />
/** Tall: three across. The next visit (June) is softly picked out. */
const MonthsTall: Art = ({ H }) => {
  const h = H / 4 - 8
  return (
    <>
      <Months cols={3} w={100} h={h} stepX={108} stepY={H / 4 + 1} />
      <rect className={s.liveRing} x={217} y={H / 4 + 2} width={100} height={h} rx={7} fill="none" stroke={INK} strokeWidth={4} />
    </>
  )
}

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

function DayTall({ H }: { H: number }) {
  const h = H > 240 ? 60 : 56
  const second = 28 + h + 6
  const free = second + h + (H > 240 ? 26 : 6)
  return (
    <>
      <Techs step={110} w={100} hours />
      <Block x={0} y={28} w={100} h={h} top="8–10" bottom="Dunn" more="Tune-up" />
      <Block x={0} y={second} w={100} h={h} top="3–5" bottom="Hunt" more="Drain" />
      <Block x={220} y={28} w={100} h={h} top="1–3" bottom="Vega" more="AC repair" />
      <Block x={110} y={28} w={100} h={2 * h + 6} top="Emergency" bottom="10–12 Lopez" more="No heat" red />
      {/* the tech taps "On my way" */}
      <g className={s.liveIn}>
        <rect x={115} y={second + h - 32} width={90} height={24} rx={12} fill="#fff" />
        <text x={160} y={second + h - 15} textAnchor="middle" fontWeight={700} fill={DARK}>On my way</text>
      </g>
      <g className={s.pop} style={at(0.3)}>
        <rect x={1} y={free} width={318} height={H - free - 2} rx={9} fill="none" stroke={LINE} strokeDasharray="5 4" />
        <text x={12} y={free + 19} fill="#c9c6c0">Not assigned</text>
        <rect x={10} y={free + 27} width={300} height={H - free - 35} rx={7} fill={PALE} />
        <text x={20} y={(free + 27 + H - 8) / 2 + 5}><tspan fontWeight={700}>Navarro</tspan> · water heater</text>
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

/** `H` set = the tall layout, with a house in each lot. */
function Lots({ H }: { H?: number }) {
  const tall = !!H
  const w = tall ? 77 : 86
  const h = H ? H / 2 - 6 : 52
  const gap = tall ? 9 : 5
  const house = (x: number, y: number, stage: string, lit: boolean) => (
    <g transform={`translate(${x} ${y + 28}) scale(${(h - 62) / 62})`}>
      <House x={0} y={0} stage={stage} lit={lit} />
    </g>
  )
  const scale = (h - 62) / 62
  return (
    <>
      {LOTS.map(([n, stage, fill], i) => {
        const x = (i % 4) * (w + 4)
        const y = Math.floor(i / 4) * (h + gap)
        const lit = n === 12
        const ink = lit ? DARK : INK
        return (
          <g key={n} className={s.pop} style={at(i * 0.07)}>
            <rect x={x + 1} y={y + 1} width={w - (tall ? 1 : 0)} height={h} rx={7} fill={fill} stroke={lit ? INK : '#55544f'} strokeWidth={lit ? 2.5 : 1} />
            <text x={x + 1 + w / 2} y={y + 22} textAnchor="middle" fontWeight={700} fill={ink}>Lot {n}</text>
            {tall ? house(x + w / 2 - 19 * scale, y, stage, lit) : null}
            <text x={x + 1 + w / 2} y={tall ? y + h - 16 : y + 42} textAnchor="middle" fontSize={tall ? '0.92em' : 13.5} fill={ink}>{stage}</text>
          </g>
        )
      })}
      {tall ? (
        // Lot 10 starts
        <g className={s.liveIn}>
          <rect x={w + 5} y={h + gap + 1} width={w - 1} height={h} rx={7} fill={WARM} stroke={GOLD} strokeWidth={2} />
          <text x={w + 5 + w / 2} y={h + gap + 22} textAnchor="middle" fontWeight={700}>Lot 10</text>
          {house(w + 5 + w / 2 - 20 * scale, h + gap, 'In progress', false)}
          <text x={w + 5 + w / 2} y={2 * h + gap - 16} textAnchor="middle">In progress</text>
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
        <text x={180} y={59}>14.9 squares</text>
        <text x={180} y={87} fontWeight={700}>Hips 91 ft</text>
      </g>
    </>
  )
}

function RoofTall({ H }: { H: number }) {
  const bottom = H - 42
  const mid = (10 + bottom) / 2
  // hips run at 45 degrees in plan, so the ridge starts as far in from the eave as half the depth
  const a = 10 + (mid - 10)
  const b = 320 - a
  const hips = `M10 10L${a} ${mid}L10 ${bottom}M310 10L${b} ${mid}L310 ${bottom}`
  return (
    <>
      <path className={s.stroke} pathLength={1} d={`M10 10H310V${bottom}H10Z`} fill={PALE} stroke={INK} strokeWidth={2} />
      <path className={s.stroke} style={at(0.25)} pathLength={1} d={hips} fill="none" stroke={INK} strokeWidth={2} />
      <path className={s.stroke} style={at(0.5)} pathLength={1} d={`M${a} ${mid}H${b}`} stroke={GOLD} strokeWidth={7} />
      {/* the measured lines trace */}
      {[`M10 10L${a} ${mid}H${b}L310 10`, `M10 ${bottom}L${a} ${mid}H${b}L310 ${bottom}`].map((d) => (
        <path key={d} className={s.liveTrace} pathLength={1} d={d} fill="none" stroke={GOLD} strokeWidth={5} strokeLinecap="round" />
      ))}
      <g className={s.pop} style={at(0.55)} fontWeight={700}>
        <text x={160} y={mid - 12} textAnchor="middle">Ridge 13 ft</text>
        {/* beside the upper left hip */}
        <text x={58} y={42}>Hips 91 ft</text>
        <text x={160} y={bottom - 22} textAnchor="middle">Pitch 8/12</text>
        <text x={160} y={H - 10} textAnchor="middle" fontSize="1.35em">14.9 squares</text>
      </g>
    </>
  )
}

const LotsLow = () => <Lots />

const DRAWINGS: Record<TradeId, { say: string; low: [number, () => JSX.Element]; tall: Art }> = {
  lawn: { say: 'Four stops in route order: Larkspur, Fern, Cole, Birch', low: [300, RouteLow], tall: RouteTall },
  cleaning: { say: 'Visits by month: March, June, September and December', low: [300, MonthsLow], tall: MonthsTall },
  service: { say: 'Day view by tech, with an emergency from 10 to 12 for Tech B', low: [300, DayLow], tall: DayTall },
  builder: { say: 'Lots 5 to 12, each with its stage', low: [358, LotsLow], tall: Lots as Art },
  roofing: { say: 'Measured roof outline with ridge and hips', low: [280, RoofLow], tall: RoofTall },
}

export default function Drawing({ id }: { id: TradeId }) {
  const { say, low: [width, Low], tall: Tall } = DRAWINGS[id]
  return (
    <>
      <svg className={s.draw} viewBox={`0 0 ${width} 112`} role="img" aria-label={say}>
        <Low />
      </svg>
      {([[s.drawTall, 260], [s.drawMid, 212]] as const).map(([name, H]) => (
        // 320 of drawing, two spare on each side so no border is sliced
        <svg key={H} className={name} viewBox={`-2 0 324 ${H}`} role="img" aria-label={say}>
          <Tall H={H} />
        </svg>
      ))}
    </>
  )
}
