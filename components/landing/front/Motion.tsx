'use client'

import { useEffect } from 'react'

/**
 * The page's two quiet behaviours: the top bar turns white once you scroll, and each [data-rise] block fades up once.
 * Without JavaScript nothing is hidden; with reduced motion nothing moves.
 */
export default function Motion() {
  useEffect(() => {
    const bar = document.querySelector<HTMLElement>('[data-bar]')
    const onScroll = () => bar?.toggleAttribute('data-solid', window.scrollY > 8)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    let io: IntersectionObserver | undefined
    if ('IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      io = new IntersectionObserver((entries) => {
        entries.forEach((e) => {
          if (!e.isIntersecting) return
          e.target.setAttribute('data-rise', 'in')
          io?.unobserve(e.target)
        })
      })
      document.querySelectorAll('[data-rise]').forEach((el) => {
        if (el.getBoundingClientRect().top < window.innerHeight) return
        el.setAttribute('data-rise', 'wait')
        io?.observe(el)
      })
    }
    return () => {
      window.removeEventListener('scroll', onScroll)
      io?.disconnect()
    }
  }, [])
  return null
}
