'use client'

import { useState, type InputHTMLAttributes } from 'react'

import { Input } from '@/components/ui/field'

/** A number box that keeps what is being typed ("0.", "") and reports the number. 0 shows as an empty box with a 0 placeholder. */
export default function DraftNumber({ value, onValue, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & { value: number; onValue: (n: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <Input
      {...rest}
      type="number"
      inputMode="decimal"
      placeholder={rest.placeholder ?? '0'}
      value={draft ?? (value ? String(value) : '')}
      onChange={(e) => { setDraft(e.target.value); onValue(Math.max(0, parseFloat(e.target.value) || 0)) }}
      onBlur={(e) => { setDraft(null); rest.onBlur?.(e) }}
    />
  )
}
