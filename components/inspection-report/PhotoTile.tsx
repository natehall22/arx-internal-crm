'use client'

import type { DragEvent, ReactNode } from 'react'
import { cn } from '@/lib/cn'

export interface PhotoState {
  id: string
  url: string | null // objectURL (local) or signed URL (server)
  width: number | null
  height: number | null
  uploaded: boolean
  failed: boolean
}

/** What dragged photos travel as (desktop), so a dragged file is never mistaken for them. */
export const DRAG_TYPE = 'application/x-report-photos'

const badge = 'pointer-events-none absolute rounded-md bg-black/75 px-1.5 text-sm font-semibold text-white' // contrast-ok: white on a dark chip over the photo

const Icon = ({ children, filled }: { children: ReactNode; filled?: boolean }) => (
  <svg aria-hidden="true" className="h-5 w-5" viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    {children}
  </svg>
)
export const StarIcon = ({ filled }: { filled?: boolean }) => (
  <Icon filled={filled}>
    <path d="M12 3.5l2.6 5.3 5.9.9-4.2 4.1 1 5.8-5.3-2.8-5.3 2.8 1-5.8-4.2-4.1 5.9-.9z" />
  </Icon>
)

/**
 * One photo in a grid. Tapping the picture selects it; the corner buttons (44px) open it large and star it. On a computer it
 * can be dragged to a side.
 */
export default function PhotoTile({
  photo,
  number,
  rotation,
  selected,
  starred,
  hasWords,
  warning,
  cover,
  onSelect,
  onOpen,
  onStar,
  onDragStart,
}: {
  photo: PhotoState
  number: number
  rotation: number
  selected: boolean
  starred: boolean
  hasWords: boolean
  warning: string | null
  cover: boolean
  onSelect: () => void
  onOpen: () => void
  onStar?: () => void
  onDragStart: (e: DragEvent) => void
}) {
  return (
    <div
      // roofing-ok: a CSS square, not roofing squares
      className={cn('relative aspect-square overflow-hidden rounded-ui border bg-inset', selected ? 'border-transparent ring-4 ring-accent' : 'border-surface-line')}
      draggable
      onDragStart={onDragStart}
    >
      <button type="button" aria-pressed={selected} aria-label={`Photo ${number}${selected ? ', selected' : ''}`} onClick={onSelect} className="block h-full w-full">
        {photo.url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={photo.url} alt="" draggable={false} loading="lazy" className="h-full w-full object-cover" style={{ transform: `rotate(${rotation}deg)` }} />
        ) : null}
      </button>
      {selected ? (
        <span className="pointer-events-none absolute left-1 top-1 flex h-7 w-7 items-center justify-center rounded-full bg-theme-primary text-theme-on-primary ring-2 ring-white">
          <Icon>
            <path d="M5 13l4 4L19 7" />
          </Icon>
        </span>
      ) : null}
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Open photo ${number}`}
        className="absolute right-0 top-0 flex h-11 w-11 items-start justify-end p-1"
      >
        <span className="flex h-7 w-7 items-center justify-center rounded-md bg-black/70 text-white">
          <Icon>
            <path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" />
          </Icon>
        </span>
      </button>
      {onStar ? (
        <button
          type="button"
          onClick={onStar}
          aria-pressed={starred}
          aria-label={starred ? `Remove star from photo ${number}` : `Star photo ${number}`}
          className="absolute bottom-0 left-0 flex h-11 w-11 items-end justify-start p-1"
        >
          <span className={cn('flex h-8 w-8 items-center justify-center rounded-full ring-1', starred ? 'bg-amber-400 text-ink ring-amber-700' : 'bg-white text-ink ring-gray-500')}>
            <StarIcon filled={starred} />
          </span>
        </button>
      ) : null}
      <span className="pointer-events-none absolute bottom-1 right-1 flex flex-col items-end gap-0.5">
        {!photo.uploaded ? <span className={cn(badge, 'static', photo.failed && 'bg-red-800')}>{photo.failed ? 'Waiting' : 'Sending'}</span> : null}
        {warning ? <span className="rounded-md bg-amber-200 px-1.5 text-sm font-semibold text-ink">{warning}</span> : null}
        {cover ? <span className={cn(badge, 'static')}>Cover</span> : null}
        {hasWords ? <span className={cn(badge, 'static')}>Words</span> : null}
      </span>
    </div>
  )
}
