/**
 * Door to door: the neighborhood, the rep's map of the same street, and three steps that change both.
 * The steps are radio buttons and CSS only (front.module.css), like the trade switch, so they work from the keyboard and
 * without JavaScript; the last step, the finished picture, is what shows first.
 * The phone follows the real canvass screen: the header and map (app/(canvass-app)/canvass/page.tsx, CanvassMap.tsx), its tabs
 * (CanvassNav.tsx) and the pin sheet while booking (LeadModal.tsx). The streets, names and times are made up.
 */
import { DOORS } from './copy'
import { AREA, HOUSES, NEIGHBORHOOD, PICKED, RESULTS } from './neighborhood'
import s from './front.module.css'

/** The phone's map is 282 wide under its header; the same percent places, seen from above. */
const onMap = (x: number, y: number): [number, number] => [141 + (x - 53) * 3.2, 80 + y * 3.4]

/** The desktop drawing is 1216 by 620: the picture at 20,140 (790 wide), the phone at its right edge (300 wide). */
const FROM = [20 + HOUSES[PICKED].x * 7.9, 140 + HOUSES[PICKED].y * 4.516]
const TO = ((p) => [916 + 9 + p[0], 9 + 70 + p[1]])(onMap(HOUSES[PICKED].x, HOUSES[PICKED].y))

/** The Sisu cut-S and the gear, as CanvassNav.tsx draws them. */
const SISU = 'M29.93 51.17Q24.77 51.17 22.85 48.60Q20.93 46.04 21.72 40.43L22.24 36.75H29.69L29.02 41.46Q28.84 42.76 29.13 43.50Q29.42 44.24 30.41 44.24Q31.44 44.24 31.92 43.64Q32.40 43.04 32.59 41.67Q32.83 39.94 32.65 38.77Q32.47 37.61 31.78 36.55Q31.08 35.49 29.78 34.08L26.85 30.87Q23.57 27.29 24.22 22.69Q24.89 17.88 27.48 15.35Q30.07 12.83 34.31 12.83Q39.49 12.83 41.27 15.59Q43.06 18.35 42.26 23.98H34.60L34.97 21.39Q35.08 20.62 34.70 20.19Q34.32 19.76 33.57 19.76Q32.67 19.76 32.18 20.26Q31.70 20.77 31.58 21.56Q31.47 22.35 31.77 23.27Q32.07 24.19 33.16 25.39L36.92 29.56Q38.05 30.80 38.95 32.18Q39.85 33.56 40.25 35.39Q40.66 37.22 40.29 39.85Q39.54 45.16 37.16 48.16Q34.78 51.17 29.93 51.17Z'
const GEAR = 'M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z M15 12a3 3 0 11-6 0 3 3 0 016 0z'
const PIN = 'M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z'
const GOLD = '#b98a2e'

/** A pin whose point is at 0,0. The outer group is for the small-screen size-up in the stylesheet. */
const Pin = ({ color, size }: { color: string; size: number }) => (
  <g className={s.doorPin}>
    <g transform={`scale(${size}) translate(-12 -22)`}>
      <path d={PIN} fill={color} stroke="#fff" strokeWidth={1.4} />
      <circle cx={12} cy={9} r={2.6} fill="#fff" />
    </g>
  </g>
)

/** The pins of one place (picture or phone): each house's result, and the gold one on the booked house. */
const Pins = ({ at, size, labels }: { at: (h: (typeof HOUSES)[number]) => [number, number]; size: number; labels?: boolean }) => (
  <g className={s.doorPins}>
    {HOUSES.map((h, i) => {
      const [x, y] = at(h)
      const [label, color] = RESULTS[h.result]
      return (
        <g key={i} transform={`translate(${x} ${y})`}>
          <g className={i === PICKED ? s.doorResult : undefined}><Pin color={color} size={size} /></g>
          {i === PICKED ? <g className={s.doorGold}><Pin color={GOLD} size={size * 1.45} /></g> : null}
          {labels ? <text className={s.doorLabel} y={13} textAnchor="middle">{label}</text> : null}
        </g>
      )
    })}
  </g>
)

const Area = ({ points }: { points: [number, number][] }) => (
  <polygon className={s.doorArea} points={points.map((p) => p.join(',')).join(' ')} />
)

const Glyph = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
)

function Phone() {
  return (
    <figure className={s.doorShot}>
      <div className={s.doorPhone} role="img" aria-label={DOORS.phone}>
        <div className={s.doorScreen} aria-hidden="true">
          <div className={s.doorBar}>
            <Glyph d="M17.657 16.657L13.414 20.9a2 2 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0zM15 11a3 3 0 11-6 0 3 3 0 016 0z" />
            <div><b>Canvass</b><span>Sam Rivera</span></div>
            <em><i />Synced</em>
          </div>
          <svg className={s.doorMap} viewBox="0 0 282 532" preserveAspectRatio="xMidYMin slice">
            <rect width={282} height={532} fill="#edebe6" />
            <g fill="none" stroke="#fff" strokeLinecap="round">
              <path d="M141 251C148 300 186 318 192 370S200 470 198 540" strokeWidth={36} />
              <path d="M-10 70C70 44 190 40 296 66" strokeWidth={24} />
            </g>
            <text x={142} y={52} textAnchor="middle" fontSize={11} fill="#3f4246">Alder Ridge Drive</text>
            <circle cx={141} cy={251} r={48} fill="#fff" />
            <circle cx={141} cy={251} r={16} fill="#dfe8d6" />
            {HOUSES.map((h, i) => {
              const [x, y] = onMap(h.x, h.y)
              return (
                <g key={i} transform={`translate(${x} ${y + 5}) rotate(${(h.x - 53) / 2.2})`}>
                  <rect x={-22} y={-14} width={44} height={31} rx={4} fill="#d9d5cd" />
                  <rect x={-22} y={-14} width={44} height={14} rx={4} fill="#cbc6bc" />
                </g>
              )
            })}
            <Area points={AREA.map(([x, y]) => onMap(x, y))} />
            <Pins at={(h) => onMap(h.x, h.y)} size={1.5} labels />
          </svg>
          <div className={s.doorTabs}>
            <span data-on><Glyph d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l4.553 2.276A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7" />Map</span>
            <span><svg viewBox="0 0 64 64"><defs><clipPath id="doorSisuCut"><path d="M0 -2 L64 -2 L64 30.84 L0 36.44 Z M0 39.29 L64 33.69 L64 66 L0 66 Z" /></clipPath></defs><rect width="64" height="64" rx="14" fill="#0A0A0B" /><g fill="#D8FF3D" clipPath="url(#doorSisuCut)"><path d={SISU} /></g></svg>Sisu</span>
            <span><Glyph d={GEAR} />Settings</span>
          </div>
          <div className={s.doorSheet}>
            <div className={s.doorSheetTop}><b>Edit Pin</b><Glyph d="M6 18L18 6M6 6l12 12" /></div>
            <div className={s.doorAddress}>
              <p><b>418</b> Alder Ridge Drive</p>
              <span>Book</span>
            </div>
            <p className={s.doorName}>Whitfield</p>
            <p className={s.doorPicked}><Glyph d="M5 13l4 4L19 7" />Time selected</p>
            <p className={s.doorTime}>Tue, Mar 16 · 10:00 AM</p>
          </div>
        </div>
      </div>
      <figcaption>Sample data</figcaption>
    </figure>
  )
}

export default function Doors() {
  return (
    <section id="door-to-door" className={s.doors}>
      <div className={s.wide} data-rise="">
        <div className={s.doorStage}>
          <div className={s.doorHead}>
            <h2>{DOORS.title}</h2>
            <p>{DOORS.say}</p>
          </div>

          <div className={s.doorScene} role="img" aria-label={DOORS.picture}>
            <picture>
              <source media="(max-width: 599px)" srcSet={NEIGHBORHOOD.small.src} />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={NEIGHBORHOOD.large.src} width={NEIGHBORHOOD.large.width} height={NEIGHBORHOOD.large.height} loading="lazy" alt="" />
            </picture>
            <svg viewBox="0 0 1600 915" aria-hidden="true">
              <Area points={AREA.map(([x, y]) => [x * 16, y * 9.15])} />
              <Pins at={(h) => [h.x * 16, h.y * 9.15]} size={3.4} />
            </svg>
          </div>

          <div className={s.doorSteps}>
            <fieldset>
              <legend className={s.hidden}>What the map shows</legend>
              {DOORS.steps.map((x, i) => (
                <label key={x.id}>
                  <input type="radio" name="door-step" id={`d-${x.id}`} aria-describedby={`d-${x.id}-say`} defaultChecked={i === DOORS.steps.length - 1} />
                  <span>{x.title}</span>
                </label>
              ))}
            </fieldset>
            <div className={s.stack}>
              {DOORS.steps.map((x) => <p key={x.id} id={`d-${x.id}-say`} data-step={x.id}>{x.say}</p>)}
            </div>
          </div>

          <Phone />

          <div className={s.doorMore}>
            <p>{DOORS.also}</p>
            <a href="#pricing">{DOORS.price}</a>
          </div>

          <svg className={s.doorLine} viewBox="0 0 1216 620" aria-hidden="true">
            <line x1={FROM[0] + 17} y1={FROM[1] - 33} x2={TO[0] - 15} y2={TO[1] - 28} />
            <circle cx={TO[0] - 15} cy={TO[1] - 28} r={3.5} />
          </svg>
        </div>
      </div>
    </section>
  )
}
