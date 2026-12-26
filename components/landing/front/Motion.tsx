'use client'

import { useEffect } from 'react'

/**
 * The page's quiet behaviours: the top bar turns white once you scroll (and says which trade shows once the switch is gone), and each [data-rise] block fades up once.
 * Without JavaScript nothing is hidden; with reduced motion nothing moves.
 */
export default function Motion() {
  useEffect(() => {
    const bar = document.querySelector<HTMLElement>('[data-bar]')
    const open = document.querySelector<HTMLElement>('[data-opening]')
    // the bar follows the reader only once this runs: without JavaScript it stays at the top, where its white text is readable
    bar?.setAttribute('data-live', '')
    const onScroll = () => {
      bar?.toggleAttribute('data-solid', window.scrollY > 8)
      // the opening (and its trade switch) has left the screen
      bar?.toggleAttribute('data-past', !!open && window.scrollY > open.offsetHeight - 72)
    }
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
