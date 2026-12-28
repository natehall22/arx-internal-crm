/** The product's Terms or Privacy page: the front page's bar and headline serif over plain, readable text. */
import Link from 'next/link'
import { PRODUCT_NAME } from '@/lib/product'
import { Logo } from '../front/FrontPage'
import { serif } from '../front/fonts'
import { EFFECTIVE, type Legal } from './words'
import s from './legal.module.css'

export default function LegalPage({ page }: { page: Legal }) {
  return (
    <div className={`${s.page} ${serif.variable}`} data-light-only>
      <header className={s.bar}>
        <Logo />
      </header>
      <main className={s.words}>
        {/* eslint-disable-next-line no-restricted-syntax -- a public page's headline, not an app page title (PageHeader) */}
        <h1>{page.title}</h1>{/* ui-ok: a public legal page, outside the app */}
        <p className={s.date}>Effective {EFFECTIVE}</p>
        {page.intro.map((p) => <p key={p}>{p}</p>)}
        {page.sections.map((x) => (
          <section key={x.title}>
            <h2>{x.title}</h2>
            {x.body?.map((p) => <p key={p}>{p}</p>)}
            {x.list ? (
              <ul>
                {x.list.map((i) => (typeof i === 'string' ? <li key={i}>{i}</li> : <li key={i.label}><b>{i.label}</b> {i.text}</li>))}
              </ul>
            ) : null}
            {x.after ? <p>{x.after}</p> : null}
          </section>
        ))}
      </main>
      <footer className={s.foot}>
        <Link href="/">{PRODUCT_NAME}</Link>
        <Link href="/terms">Terms</Link>
        <Link href="/privacy">Privacy</Link>
      </footer>
    </div>
  )
}
