'use client'

import { useState } from 'react'

import CrewGutterBlock from '@/components/crew/CrewGutterBlock'
import type { CrewRunSheet } from '@/lib/job-run-sheet'

/**
 * The office's run sheet on a crew stop, above Start: "Read before you start" (always open: the notes that save the day, like a septic
 * line under grade) and a collapsible "Scope" list of names and counts. Never a price. Prints open, black on white.
 */
export default function CrewRunSheetBox({ sheet, part = 'both', scopeOpen = false, scopeLabel = 'Work to do', readTitle = 'Read before you start' }: { sheet: CrewRunSheet; /** The list's heading (the sub portal keeps "Scope"). */ scopeLabel?: string; /** The notes' heading; "Be careful" once the job runs. */ readTitle?: string; /** The crew day flow shows the notes before Start and the scope once running. */ part?: 'both' | 'read' | 'scope'; scopeOpen?: boolean }) {
  const [open, setOpen] = useState(scopeOpen)
  const count = sheet.scope.length + (sheet.scopeText ? 1 : 0)
  return (
    <div className="crew-print mt-3 flex flex-col gap-2 text-[#2c2c2a]" data-testid="crew-run-sheet">
      {part !== 'scope' && sheet.headsUp.length > 0 ? (
        <section aria-label={readTitle} className="crew-panel rounded-ui border border-amber-600 bg-[#fff4cc] p-3" data-testid="crew-heads-up">
          <h3 className="text-lg font-bold">{readTitle}</h3>
          <ul className="mt-1 flex flex-col gap-2">
            {sheet.headsUp.map((h, i) => (
              <li key={i} className="whitespace-pre-wrap break-words text-base">
                {h.label ? <span className="font-bold">{`${h.label}: `}</span> : null}
                {h.body}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {part !== 'read' && sheet.gutters ? <CrewGutterBlock gutters={sheet.gutters} /> : null}
      {part !== 'read' && count > 0 ? (
        <section aria-label={scopeLabel} className="crew-panel rounded-ui border border-surface-line bg-white">
          <button type="button" aria-expanded={open} className="look-btn-secondary flex min-h-[52px] w-full items-center justify-between rounded-ui px-3 text-left text-lg font-bold" onClick={() => setOpen((o) => !o)}>
            <span>{`${scopeLabel} (${count})`}</span>
            <span aria-hidden>{open ? 'Hide' : 'Show'}</span>
          </button>
          <p className="hidden px-3 pt-2 text-lg font-bold print:block">{scopeLabel}</p>
          <div className={`crew-scope-body px-3 pb-3 ${open ? 'block' : 'hidden'}`}>
            {sheet.scopeText ? <p className="mt-2 whitespace-pre-wrap break-words text-base">{sheet.scopeText}</p> : null}
            {sheet.scope.length > 0 ? (
              <ul className="mt-2 flex flex-col gap-1">
                {sheet.scope.map((l, i) => (
                  <li key={i} className="flex items-baseline justify-between gap-3 border-b border-surface-line py-1 text-base">
                    <span className="min-w-0 break-words">{l.name}</span>
                    <span className="shrink-0 font-bold">{l.count}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </section>
      ) : null}
    </div>
  )
}
