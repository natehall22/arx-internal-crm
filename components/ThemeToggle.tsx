'use client'

import { useEffect, useRef, useState } from 'react'
import { Check, Moon, Sun } from 'lucide-react'

import { applyTheme, readThemeMode, saveThemeMode, THEME_MODES, THEME_MODE_LABELS, type ThemeMode } from '@/lib/theme-mode'

/** The person who is signed in, as the root layout put it on <html>. */
const viewerId = () => document.documentElement.getAttribute('data-uid') || 'anon'

/** Top bar: each person picks their own theme (lib/theme-mode.ts). */
export default function ThemeToggle() {
  const [mode, setMode] = useState<ThemeMode>('system')
  const [dark, setDark] = useState(false)
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const current = readThemeMode(viewerId())
    setMode(current)
    applyTheme(current)
    setDark(document.documentElement.getAttribute('data-theme') === 'dark')
    const q = window.matchMedia?.('(prefers-color-scheme: dark)')
    const follow = () => {
      applyTheme(readThemeMode(viewerId()))
      setDark(document.documentElement.getAttribute('data-theme') === 'dark')
    }
    q?.addEventListener?.('change', follow)
    return () => q?.removeEventListener?.('change', follow)
  }, [])

  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc) }
  }, [open])

  const pick = (m: ThemeMode) => {
    saveThemeMode(viewerId(), m)
    setMode(m)
    setDark(document.documentElement.getAttribute('data-theme') === 'dark')
    setOpen(false)
  }

  return (
    <div ref={box} className="relative">
      <button type="button" aria-label="Theme" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="look-topicon inline-flex h-11 w-11 items-center justify-center rounded-full text-gray-200 hover:bg-gray-700">
        {dark ? <Moon className="h-5 w-5" aria-hidden /> : <Sun className="h-5 w-5" aria-hidden />}
      </button>
      {open && (
        <div className="absolute right-0 top-full z-[100] mt-2 w-48 overflow-hidden rounded-ui border border-gray-200 bg-white py-1 shadow-xl">{/* ui-ok: a small dropdown panel under the top-bar button, like the notification list */}
          {THEME_MODES.map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} onClick={() => pick(m)} className="flex min-h-[44px] w-full items-center justify-between px-3 text-left text-base font-medium text-ink hover:bg-gray-50">
              {THEME_MODE_LABELS[m]}
              {mode === m && <Check className="h-4 w-4" aria-hidden />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
