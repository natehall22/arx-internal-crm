/**
 * The canvass app's Map tab, drawn from the real screen (app/(canvass-app)/canvass: page.tsx header, CanvassMap.tsx controls,
 * pin shapes and default colors, CanvassNav.tsx as a rep sees it). The streets, houses and doors are made up.
 * Drawn in the page, so there is no picture to download.
 */
import { DOORS } from './copy'
import s from './front.module.css'

const W = 376
const H = 540
const TILT = -9
/** A point on the tilted street plan, where it lands on the screen (the pins stay upright). */
const at = (x: number, y: number): [number, number] => {
  const a = (TILT * Math.PI) / 180
  const dx = x - W / 2
  const dy = y - H / 2
  return [W / 2 + dx * Math.cos(a) - dy * Math.sin(a), H / 2 + dx * Math.sin(a) + dy * Math.cos(a)]
}

const STREETS: [string, number][] = [['Fern Street', 118], ['Larkspur Court', 282], ['Cole Avenue', 446]]
const CROSS = 262
const LOTS = [-44, 4, 52, 100, 148, 196, 328, 376, 424]
const ROWS = STREETS.flatMap(([, y]) => [y - 40, y + 40])

type Result = 'hot' | 'back' | 'away' | 'no' | 'set'
/** The real default pin colors (CanvassMap.tsx). */
const COLOR: Record<Result, string> = { hot: '#EF4444', back: '#F59E0B', away: '#9CA3AF', no: '#6B7280', set: '#10B981' }
const PINS: [number, number, Result][] = [
  [52, 78, 'away'], [100, 78, 'no'], [196, 78, 'back'],
  [100, 158, 'set'], [148, 158, 'away'], [376, 158, 'hot'],
  [52, 242, 'back'], [148, 242, 'hot'], [196, 242, 'away'], [328, 242, 'no'],
  [52, 322, 'no'], [100, 322, 'away'], [328, 322, 'back'],
  [148, 406, 'set'], [196, 406, 'away'], [376, 406, 'away'],
]
const SOLD: [number, number] = [100, 242]
const HERE: [number, number] = [181, 282]
/** A work area as CanvassMap.tsx draws it: the area's color (the editor's default), a 2px outline and a 13% fill, no name. */
const AREA: [number, number][] = [[76, 46], [256, 46], [264, 282], [350, 282], [350, 428], [73, 428]]
const AREA_COLOR = '#6366F1'

const Icon = ({ d, width = 1.8 }: { d: string; width?: number }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
)
/** The Sisu cut-S and the gear, as CanvassNav.tsx draws them. */
const SISU = 'M29.93 51.17Q24.77 51.17 22.85 48.60Q20.93 46.04 21.72 40.43L22.24 36.75H29.69L29.02 41.46Q28.84 42.76 29.13 43.50Q29.42 44.24 30.41 44.24Q31.44 44.24 31.92 43.64Q32.40 43.04 32.59 41.67Q32.83 39.94 32.65 38.77Q32.47 37.61 31.78 36.55Q31.08 35.49 29.78 34.08L26.85 30.87Q23.57 27.29 24.22 22.69Q24.89 17.88 27.48 15.35Q30.07 12.83 34.31 12.83Q39.49 12.83 41.27 15.59Q43.06 18.35 42.26 23.98H34.60L34.97 21.39Q35.08 20.62 34.70 20.19Q34.32 19.76 33.57 19.76Q32.67 19.76 32.18 20.26Q31.70 20.77 31.58 21.56Q31.47 22.35 31.77 23.27Q32.07 24.19 33.16 25.39L36.92 29.56Q38.05 30.80 38.95 32.18Q39.85 33.56 40.25 35.39Q40.66 37.22 40.29 39.85Q39.54 45.16 37.16 48.16Q34.78 51.17 29.93 51.17Z'
const GEAR = 'M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z M15 12a3 3 0 11-6 0 3 3 0 016 0z'
const PIN_OUTLINE = 'M17.657 16.657L13.414 20.9a2 2 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0zM15 11a3 3 0 11-6 0 3 3 0 016 0z'

export default function DoorMap() {
  const sold = at(...SOLD)
  const here = at(...HERE)
  return (
    <figure className={s.doorShot}>
      <div className={`${s.phone} ${s.doorPhone}`} role="img" aria-label={DOORS.picture}>
        <div className={s.doorScreen} aria-hidden="true">
          <div className={s.doorBar}>
            <Icon d={PIN_OUTLINE} width={2} />
            <div><b>Canvass</b><span>Sam Rivera</span></div>
            <em><i />Synced</em>
          </div>
          <div className={s.doorMap}>
            <svg viewBox={`0 0 ${W} ${H}`} className={s.doorStreets}>
              <rect width={W} height={H} fill="#ebe9e4" />
              <g transform={`rotate(${TILT} ${W / 2} ${H / 2})`}>
                <rect x={282} y={468} width={170} height={130} rx={18} fill="#cfe3c6" />
                {STREETS.map(([name, y]) => <rect key={name} x={-90} y={y - 13} width={560} height={26} fill="#fff" />)}
                <rect x={CROSS - 13} y={-90} width={26} height={720} fill="#fff" />
                {ROWS.flatMap((y) => LOTS.map((x) => (x > 282 && y > 470 ? null : (
                  <g key={`${x}.${y}`}>
                    <rect x={x - 15} y={y - 13} width={30} height={26} rx={3} fill="#d8d4cc" />
                    <rect x={x - 15} y={y - 13} width={30} height={12} rx={3} fill="#cbc6bd" />
                  </g>
                ))))}
                {STREETS.map(([name, y]) => <text key={name} x={name === 'Cole Avenue' ? 150 : name === 'Fern Street' ? 136 : 126} y={y + 4} textAnchor="middle" fontSize={11} fill="#4a4d51">{name}</text>)}
                <text transform={`translate(${CROSS + 4} 362) rotate(-90)`} textAnchor="middle" fontSize={11} fill="#4a4d51">Birch Lane</text>
              </g>
              <polygon points={AREA.map((p) => at(...p).join(',')).join(' ')} fill={AREA_COLOR} fillOpacity={0.13} stroke={AREA_COLOR} strokeOpacity={0.92} strokeWidth={2} strokeLinejoin="round" />
              <circle cx={here[0]} cy={here[1]} r={18} fill="#4F46E5" opacity={0.18} />
              <circle cx={here[0]} cy={here[1]} r={8} fill="#4F46E5" stroke="#fff" strokeWidth={3} />
              {PINS.map(([x, y, r]) => {
                const [px, py] = at(x, y)
                return (
                  <path key={`${x}.${y}`} transform={`translate(${px - 18} ${py - 31}) scale(1.5)`} d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z" fill={COLOR[r]} stroke="#fff" strokeWidth={1.4} />
                )
              })}
              <g transform={`translate(${sold[0] - 19} ${sold[1] - 41})`}>
                <path d="M19 43L12 29h14z" fill="#15803d" stroke="#fff" strokeWidth={1.5} strokeLinejoin="round" />
                <circle cx={19} cy={17} r={15} fill="#16a34a" stroke="#fff" strokeWidth={3} />
                <text x={19} y={23.5} textAnchor="middle" fontSize={19} fontWeight={700} fill="#fff">$</text>
              </g>
            </svg>
            <span className={`${s.doorRound} ${s.doorSearch}`}><Icon d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" width={2} /></span>
            <span className={s.doorFilter}><i />All Pins<Icon d="M19 9l-7 7-7-7" width={2} /></span>
            <span className={`${s.doorRound} ${s.doorLocate}`}><Icon d={PIN_OUTLINE} width={2} /></span>
            <span className={`${s.doorRound} ${s.doorCompass}`}>
              <svg viewBox="0 0 24 24"><path d="M12 2L8 10h8L12 2z" fill="#EF4444" /><path d="M12 22l4-8H8l4 8z" fill="#9CA3AF" /></svg>
            </span>
            <span className={s.doorAdd}><Icon d="M12 6v12m6-6H6" width={2} /></span>
          </div>
          <div className={s.doorTabs}>
            <span data-on><Icon d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l4.553 2.276A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7" />Map</span>
            <span><svg viewBox="0 0 64 64"><defs><clipPath id="doorSisuCut"><path d="M0 -2 L64 -2 L64 30.84 L0 36.44 Z M0 39.29 L64 33.69 L64 66 L0 66 Z" /></clipPath></defs><rect width="64" height="64" rx="14" fill="#0A0A0B" /><g fill="#D8FF3D" clipPath="url(#doorSisuCut)"><path d={SISU} /></g></svg>Sisu</span>
            <span><Icon d={GEAR} />Settings</span>
          </div>
        </div>
      </div>
      <figcaption>
        <ul aria-label="Map key">
          {DOORS.pins.map(([label, color]) => (
            <li key={label}><i style={{ background: color }} aria-hidden="true" />{label}</li>
          ))}
          <li><i className={s.doorAreaKey} aria-hidden="true" />{DOORS.area}</li>
        </ul>
        <p>Sample data</p>
      </figcaption>
    </figure>
  )
}
