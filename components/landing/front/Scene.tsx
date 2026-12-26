/** The estimate's photo slot, until a real picture goes there: one house, marked for the trade's work. */
import type { TradeId } from './copy'

const INK = '#2b2a27'
const GOLD = '#c99b3f'

export default function Scene({ id }: { id: TradeId }) {
  const frame = id === 'builder'
  return (
    <svg viewBox="0 0 240 130" role="img" aria-label="Drawing of the house" preserveAspectRatio="xMidYMid slice">
      <rect width="240" height="130" fill="#eceae4" />
      <rect y="104" width="240" height="26" fill={id === 'lawn' ? '#8fae7d' : '#cfccc3'} />
      {id === 'lawn' ? <path d="M14 112H92M14 112v12H92v-12" fill="none" stroke={GOLD} strokeWidth="3" /> : null}
      {frame ? (
        <path d="M60 104V56L122 22L184 56V104M60 56H184M80 104V56M100 104V56M122 104V22M144 104V56M164 104V56" fill="none" stroke={INK} strokeWidth="2.5" />
      ) : (
        <>
          <path d="M60 104V58H184V104Z" fill={id === 'cleaning' ? '#d8d3c6' : '#fbfaf6'} stroke={INK} strokeWidth="2" />
          {id === 'cleaning' ? <path d="M122 59h61v44h-61z" fill="#fff" /> : null}
          <path d="M48 60L90 26H154L196 60Z" fill={id === 'roofing' ? '#f3e3bd' : '#5b5953'} stroke={INK} strokeWidth="2" />
          {id === 'roofing' ? <path d="M48 60L90 26M196 60L154 26M90 26H154" stroke={GOLD} strokeWidth="4" fill="none" /> : null}
          <path d="M112 104V76h20v28M72 70h24v18H72zM148 70h24v18h-24z" fill="#e8c984" stroke={INK} strokeWidth="2" />
          {id === 'service' ? <><circle cx="160" cy="96" r="12" fill="#b3261e" opacity=".22" /><path d="M154 104V88h13v16M160 88V72h-30" fill="none" stroke="#b3261e" strokeWidth="2.5" /></> : null}
        </>
      )}
      <circle cx="30" cy="84" r="18" fill="#9bb08c" />
      <path d="M30 104V84" stroke={INK} strokeWidth="2" />
      <circle cx="212" cy="90" r="14" fill="#b4c3a6" />
      <path d="M212 104V90" stroke={INK} strokeWidth="2" />
    </svg>
  )
}
