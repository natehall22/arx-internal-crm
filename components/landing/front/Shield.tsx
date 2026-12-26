/** The shield mark as vectors. `line` draws it in outline (the close), with one light pass along the gold edge. */
import { BODY, LETTERS, WEDGE } from './shieldPaths'
import s from './front.module.css'

export default function Shield({ className, line = false }: { className?: string; line?: boolean }) {
  return (
    <svg className={`${line ? s.shieldLine : s.shieldSolid} ${className ?? ''}`} viewBox="-4 -4 530 678" aria-hidden="true" focusable="false">
      <path className={s.shBody} d={BODY} fillRule="evenodd" />
      <path className={s.shWedge} d={WEDGE} fillRule="evenodd" />
      <path className={s.shLetters} d={LETTERS} fillRule="evenodd" />
      {line ? <path className={s.shLight} d={WEDGE} pathLength={1} /> : null}
    </svg>
  )
}
