/**
 * The CRM on top of the opening picture: the Today screen's own schedule rows (components/today/TodaysCrews) and Emergency badge,
 * in the look a new company gets (Pearl & Sage), fed the sample day. Not links: nothing here opens.
 */
import type { CSSProperties } from 'react'
import { EmergencyBadge } from '@/components/schedule/EmergencyBadge'
import { CrewRows } from '@/components/today/TodaysCrews'
import { lookStyle } from '@/lib/company-look'
import type { Trade } from './copy'
import s from './front.module.css'

const LOOK = lookStyle({ preset: 'pearl_sage' }) as CSSProperties

export default function RouteCard({ t }: { t: Trade }) {
  const c = t.route
  return (
    <div className={s.route} style={LOOK} data-route>
      <div className={s.routeHead}>
        <p className={s.routeTitle}>{c.title}</p>
        <p className={s.sample}>Sample data</p>
        <p className={s.routeSub}>{c.sub}</p>
      </div>
      {c.urgent ? (
        <div className={s.urgentCall}>
          <p><EmergencyBadge /> <b>{c.urgent.who}</b></p>
          <p>{c.urgent.address} · {c.urgent.tech}</p>
          <p><b>Arrive {c.urgent.arrive}</b></p>
        </div>
      ) : null}
      {c.later ? <p className={s.later}>{c.later}</p> : null}
      {c.file ? (
        <dl className={s.file}>
          {c.file.map(([k, v, signal]) => (
            <div key={k}>
              <dt><i className={signal === 'wait' ? s.wait : s.good} aria-hidden="true" />{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {c.rows.length ? <CrewRows rows={c.rows.map(([time, where, work, crew, pill], i) => ({ id: String(i), time, where, crew: crew || work, trade: crew ? work : '', pill, href: null }))} total={c.total ?? c.rows.length} empty="" /> : null}
    </div>
  )
}
