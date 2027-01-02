'use client'

/**
 * The win screen: full screen in the company's colors, the winner's photo in a gold ring, one light sweep, Close and
 * Share. Once per person per contest, only for a final result, only inside Sisu, and never over somebody who is typing
 * or over another dialog.
 */
import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'

import { SisuFace } from '@/components/sisu/look/pieces'
import { usePersonPage } from '@/components/sisu/RepProfileModal'
import { Sweeps } from '@/components/sisu/look/sweeps'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { toast } from '@/components/ui/toast'
import type { ContestBoard } from '@/lib/sisu-contests-db'
import { BOARD_UNITS, shortName, unitWord } from '@/lib/sisu-look'
import { contestResult } from '@/lib/sisu-win'

const typing = () => {
  const el = document.activeElement as HTMLElement | null
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
}
const RETRY_MS = 1500

/** The words that are shared: names, contest and number. Never a prize's dollars. */
export function shareText(board: ContestBoard): string {
  const r = contestResult(board, shortName)
  return `${r.headline}: ${board.name}${r.line ? `, ${r.line}` : ''}.`
}

async function share(text: string) {
  try {
    if (navigator.share) return await navigator.share({ text })
    await navigator.clipboard.writeText(text)
    toast('Copied')
  } catch (e) {
    if ((e as { name?: string } | null)?.name !== 'AbortError') toast.error('Could not share')
  }
}

export default function WinScreen({ initial }: { /** Harness and tests. */ initial?: ContestBoard }) {
  const path = usePathname()
  // Somebody running the store is working, not looking at Sisu.
  const away = !!path?.startsWith('/sisu/store/manage')
  const [asked, setAsked] = useState(false)
  const [board, setBoard] = useState<ContestBoard | null>(initial ?? null)
  const [openPerson, personPage] = usePersonPage()

  useEffect(() => {
    if (initial || away || asked) return
    let gone = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const show = (b: ContestBoard) => {
      if (gone) return
      // Typing: not this visit. Another dialog open: when it closes.
      if (typing()) return
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) {
        timer = setTimeout(() => show(b), RETRY_MS)
        return
      }
      setAsked(true)
      setBoard(b)
      void fetch('/api/sisu/wins', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contestId: b.id }) }).catch(() => undefined)
    }
    void fetch('/api/sisu/wins', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { board?: ContestBoard | null } | null) => {
        if (json?.board) show(json.board)
      })
      .catch(() => undefined)
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [initial, away, asked])

  if (!board) return null
  const result = contestResult(board, shortName)
  if (!result.winners.length) return null
  const unit = BOARD_UNITS[board.metric]
  const top = result.winners[0]
  const same = result.winners.every((w) => w.value === top.value)
  const prize = board.rewards.find((r) => r.place === 1)?.label
  const many = result.winners.length > 1
  const face = (w: (typeof result.winners)[number]) => <span className="sisu-brushed rounded-full"><SisuFace name={w.name} photo={w.photo} size={many ? 'lg' : 'hero'} /></span>
  return (
    <Dialog open onOpenChange={(open) => { if (!open) setBoard(null) }}>
      <DialogContent
        title={result.headline}
        titleClassName="sr-only"
        className="sisu-panel sisu-deep isolate !inset-0 !h-[100dvh] !max-h-none !w-full !max-w-none !translate-x-0 !translate-y-0 !gap-0 !rounded-none !p-0"
      >
        <div className="relative isolate mx-auto flex min-h-full w-full max-w-md flex-col items-center px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-6 text-center">
          <Sweeps className="sisu-sweep-once top-16 h-80" />
          <p className="break-words text-3xl font-extrabold leading-tight tracking-tight">{board.name}</p>
          <ul aria-label="Winners" className="my-auto flex flex-wrap items-center justify-center gap-4 py-4">
            {result.winners.slice(0, 6).map((w) => (
              <li key={w.id}>
                {/* A team's face is not a person. */}
                {board.teams ? face(w) : (
                  <button type="button" aria-label={`Open ${w.name}`} onClick={() => openPerson({ id: w.id, name: w.name, photo: w.photo, scope: 'national', from: { period: null, label: `in ${board.name}`, place: 1, value: w.value, unit } })} className="rounded-full">{face(w)}</button>
                )}
              </li>
            ))}
          </ul>
          <p aria-hidden="true" className="break-words text-4xl font-extrabold leading-tight tracking-tight">{result.headline}</p>
          {same ? (
            <p className="mt-1 text-3xl font-extrabold"><span className="sisu-gold-num text-5xl tabular-nums">{top.value.toLocaleString('en-US')}</span> {unitWord(unit, top.value)}{many ? ' each' : ''}</p>
          ) : null}
          {prize ? (
            <div className="mt-4 flex flex-col items-center gap-2">
              {board.prize?.imageUrl ? <img src={board.prize.imageUrl} alt="" className="sisu-fade h-56 w-56 object-cover" /> : null}
              <p className="break-words text-xl font-semibold">{prize}</p>
            </div>
          ) : null}
          <div className="mt-5 w-full space-y-2">
            <button type="button" onClick={() => void share(shareText(board))} className="sisu-tab-on min-h-[52px] w-full rounded-full text-xl font-extrabold">Share</button>
            <Button variant="ghost" onClick={() => setBoard(null)} className="sisu-glass min-h-[48px] w-full !rounded-full text-lg">Close</Button>
          </div>
        </div>
        {personPage}
      </DialogContent>
    </Dialog>
  )
}
