'use client'

import { useState } from 'react'
import { Button, Dialog, DialogContent, DialogFooter } from '@/components/ui'

/** The same words for every selected photo: tap a ready-made line or type one. */
export default function WordsSheet({ count, chips, onAdd, onClose }: { count: number; chips: string[]; onAdd: (words: string) => void; onClose: () => void }) {
  const [words, setWords] = useState('')
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Words for ${count} photo${count > 1 ? 's' : ''}`} description="Tap a line or type your own. Words already on a photo are kept." showClose>
        <div className="flex flex-wrap gap-2">
          {chips.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => onAdd(c)}
              className="min-h-tap rounded-full border border-surface-line bg-surface px-4 py-2 text-left text-ui-base font-medium text-ink"
            >
              {c}
            </button>
          ))}
        </div>
        <textarea
          rows={2}
          value={words}
          onChange={(e) => setWords(e.target.value)}
          placeholder="Or type what these show"
          aria-label="Words for the selected photos"
          className="w-full rounded-ui border border-gray-400 bg-white p-3 text-base text-ink"
        />
        <DialogFooter>
          <Button onClick={() => onAdd(words)} disabled={!words.trim()}>
            Add to {count} photo{count > 1 ? 's' : ''}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
