'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import s from './front.module.css'

/** Phone only: the one main button stays in thumb reach once the hero's button has scrolled away, and steps aside for the closing one. */
export default function PhoneBar() {
  const [show, setShow] = useState(false)
  useEffect(() => {
    const marks = Array.from(document.querySelectorAll('[data-book]'))
    if (!marks.length || !('IntersectionObserver' in window)) return
    const seen = new Set<Element>()
    const onScroll = () => setShow(seen.size === 0 && marks[0].getBoundingClientRect().bottom < 0)
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => (e.isIntersecting ? seen.add(e.target) : seen.delete(e.target)))
      onScroll()
    })
    marks.forEach((m) => io.observe(m))
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      io.disconnect()
      window.removeEventListener('scroll', onScroll)
    }
  }, [])
  if (!show) return null
  return (
    <div className={s.phoneBar}>
      <Link href="/trial" className={s.button}>Book a walkthrough</Link>
    </div>
  )
}
