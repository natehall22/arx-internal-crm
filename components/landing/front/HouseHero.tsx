'use client'

import { useEffect, useRef, useState } from 'react'
import HouseScene from '../HouseScene'
import RoofModel from '../RoofModel'
import type { StoryProgress } from '../house-scene-three'
import s from './front.module.css'

/**
 * The same 3D house as today's page, without the scroll takeover: it plays Knock, Measure, Build on a loop in one screen.
 * A tap stops the loop on that step; it only runs while on screen, and never under reduced motion.
 */
const STEPS = [
  { key: 'Lead', p: 0.3, line: 'A knock or a call becomes a lead on the map.' },
  { key: 'Measure', p: 0.66, line: 'Measure the roof, and the numbers go into the quote.' },
  { key: 'Build', p: 0.95, line: 'What was signed becomes the order and the crew’s day.' },
] as const

const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

export default function HouseHero() {
  const stageRef = useRef<HTMLDivElement>(null)
  const progress = useRef<StoryProgress>({ p: 0, draw: 0, lift: 0, pin: 0 })
  const target = useRef(0)
  const [step, setStep] = useState(-1)
  const [auto, setAuto] = useState(true)

  useEffect(() => {
    target.current = step < 0 ? 0 : STEPS[step].p
    const stage = stageRef.current
    if (!stage) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    let raf = 0
    const tick = () => {
      const was = progress.current.p
      const p = reduced || Math.abs(target.current - was) < 0.002 ? target.current : was + (target.current - was) * 0.05
      const draw = clamp01((p - 0.47) / 0.16)
      const lift = clamp01((p - 0.72) / 0.18)
      const pin = clamp01((p - 0.2) / 0.07) * (1 - clamp01((p - 0.44) / 0.05))
      progress.current = { p, draw, lift, pin }
      stage.style.setProperty('--rot', `${-32 + p * 250}deg`)
      stage.style.setProperty('--draw', draw.toFixed(3))
      stage.style.setProperty('--lift', lift.toFixed(3))
      stage.style.setProperty('--pin', pin.toFixed(3))
      if (p !== target.current) raf = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(raf)
  }, [step])

  useEffect(() => {
    const stage = stageRef.current
    if (!auto || !stage || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let onScreen = true
    const io = new IntersectionObserver(([e]) => (onScreen = e.isIntersecting))
    io.observe(stage)
    const timer = window.setInterval(() => {
      if (onScreen && !document.hidden) setStep((n) => (n + 1) % STEPS.length)
    }, 4200)
    return () => {
      io.disconnect()
      window.clearInterval(timer)
    }
  }, [auto])

  return (
    <div className={s.houseWrap}>
      <div ref={stageRef} className={s.stage}>
        <div className={s.scene}>
        <HouseScene
          progress={progress}
          fallback={
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="h-[520px] w-[640px] scale-[0.55] lg:scale-100" style={{ perspective: '1700px' }}>
                <div className="relative h-full w-full" style={{ transformStyle: 'preserve-3d' }}>
                  <RoofModel />
                </div>
              </div>
            </div>
          }
        />
        </div>
        <div className={s.chip} data-on={step === 0}>
          <small>New lead</small>
          <b>12 Example Lane</b>
        </div>
        <div className={s.chip} data-on={step === 1}>
          <small>Roof total</small>
          <b>14.9 squares</b>
        </div>
        <div className={s.chip} data-on={step === 2}>
          <small>Signed</small>
          <b>Install Tuesday</b>
        </div>
      </div>
      <div className={s.stepper} role="group" aria-label="How a roofing job moves">
        {STEPS.map((x, i) => (
          <button
            key={x.key}
            type="button"
            aria-pressed={step === i}
            onClick={() => {
              setAuto(false)
              setStep(i)
            }}
          >
            {x.key}
          </button>
        ))}
      </div>
      <p className={s.houseLine}>{step < 0 ? 'Watch one roofing job: lead, measure, build.' : STEPS[step].line}</p>
    </div>
  )
}
