/** A small drawing for each feature row. Not screenshots. */
import type { ReactNode } from 'react'
import s from './front.module.css'

const Btn = ({ x, y, w, children, dark }: { x: number; y: number; w: number; children: string; dark?: boolean }) => (
  <>
    <rect x={x} y={y} width={w} height={26} rx={13} fill={dark ? '#141414' : '#fff'} stroke="#141414" />
    <text x={x + w / 2} y={y + 18} textAnchor="middle" fontWeight={700} fill={dark ? '#fff' : '#141414'}>{children}</text>
  </>
)
const Sheet = ({ x = 40, w = 160, children }: { x?: number; w?: number; children: ReactNode }) => (
  <>
    <rect x={x} y={8} width={w} height={126} rx={10} fill="#fff" stroke="#d6d3cb" />
    {children}
  </>
)
const Pin = ({ x, y, fill }: { x: number; y: number; fill: string }) => (
  <path d={`M${x} ${y}c-7-9-11-13-11-19a11 11 0 0 1 22 0c0 6-4 10-11 19z`} fill={fill} stroke="#141414" />
)
const roads = <path d="M0 48H240M0 104H240M74 0V140M164 0V140" stroke="#fff" strokeWidth={12} />

const quoteSheet = (price: string) => <Sheet><text x={56} y={40} fontWeight={700}>Quote</text><text x={56} y={62}>Total</text><text x={184} y={62} textAnchor="end" fontWeight={700}>{price}</text><path d="M56 74H184" stroke="#e1e1de" /><Btn x={56} y={90} w={128} dark>Approve</Btn></Sheet>

const ART: Record<string, ReactNode> = {
  'Time clock and hourly billing': <><circle cx={62} cy={70} r={38} fill="#fff" stroke="#141414" strokeWidth={3} /><path d="M62 46v24l17 11" fill="none" stroke="#141414" strokeWidth={4} strokeLinecap="round" /><Sheet x={116} w={108}><text x={128} y={40} fontWeight={700}>Invoice</text><text x={128} y={64}>Labor</text><text x={128} y={86} fontWeight={700}>3.5 h</text></Sheet></>,
  'Customer portal': <Sheet><text x={56} y={38} fontWeight={700}>Your visits</text><text x={56} y={64}>Fri, Mar 12</text><path d="M56 74H184" stroke="#e1e1de" /><text x={56} y={94}>Your invoices</text><Btn x={56} y={101} w={128}>Pay online</Btn></Sheet>,
  'Card and bank payments': <><rect x={36} y={30} width={150} height={88} rx={10} fill="#141414" /><rect x={36} y={50} width={150} height={16} fill="#55534f" /><rect x={50} y={82} width={34} height={22} rx={4} fill="#e2bf73" /><circle cx={188} cy={104} r={22} fill="#2f9a5f" /><path d="M178 104l7 7 13-14" fill="none" stroke="#fff" strokeWidth={5} /></>,
  'Door knocking map': <>{roads}<Pin x={40} y={40} fill="#2f9a5f" /><Pin x={120} y={96} fill="#e2bf73" /><Pin x={200} y={40} fill="#fff" /><Pin x={120} y={40} fill="#2f9a5f" /></>,
  'Roof age and solar (add-on)': <>{roads}<rect x={92} y={62} width={54} height={32} fill="#e2bf73" stroke="#141414" /><path d="M188 66h40v28h-40zM188 80h40M208 66v28" fill="#2f4a6d" stroke="#fff" /><rect x={12} y={112} width={104} height={22} rx={11} fill="#141414" /><text x={64} y={128} textAnchor="middle" fill="#fff" fontWeight={700}>Roof 18 yrs</text></>,
  'Stage templates': <Sheet><text x={56} y={38} fontWeight={700}>New home</text>{['Site work', 'Framing', 'Finishes', 'Final walk'].map((x, i) => <g key={x}><circle cx={62} cy={55 + i * 22} r={6} fill={i < 2 ? '#141414' : '#fff'} stroke="#141414" /><text x={76} y={60 + i * 22}>{x}</text></g>)}</Sheet>,
  'Contracts signed online': <Sheet><text x={56} y={38} fontWeight={700}>Contract</text><path d="M56 52H184M56 62H170M56 72H178" stroke="#c9c6be" strokeWidth={3} /><path d="M62 108c8-22 16-24 14-10s4 16 14 2s10-10 10 0s10 6 20-6s14-4 8 4s14 4 34-8" fill="none" stroke="#141414" strokeWidth={2} /><path d="M56 118H184" stroke="#141414" /></Sheet>,
}

export default function RowArt({ name, price }: { name: string; price: string }) {
  return (
    <svg className={s.rowArt} viewBox="0 0 240 140" aria-hidden="true">
      <rect width={240} height={140} rx={12} fill="#f1efe9" />
      {name === 'Quotes approved online' ? quoteSheet(price) : ART[name]}
    </svg>
  )
}
