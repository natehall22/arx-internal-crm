import { Fragment } from 'react'

/** "3 overdue", "12 days late", "Overdue". No lookbehind: Safari before 16.4 cannot load a file that has one. */
const LATE = /(\b\d+ overdue\b|\b\d+ days? late\b|\boverdue\b)/i

/** The late words inside a line, in the late color; the rest of the line is left alone. `mark` = a pink chip around them. */
export function LateWords({ text, mark }: { text: string; mark?: boolean }) {
  const parts = text.split(LATE)
  if (parts.length === 1) return <>{text}</>
  const cls = mark ? 'whitespace-nowrap rounded-ui bg-red-100 px-1.5 font-semibold text-red-900' : 'font-semibold text-danger'
  return <>{parts.map((p, i) => <Fragment key={i}>{i % 2 && !p.startsWith('0 ') ? <span className={cls} data-late>{p}</span> : p}</Fragment>)}</>
}
