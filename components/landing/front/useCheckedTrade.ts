'use client'

import { useEffect, useState } from 'react'
import type { TradeId } from './copy'

/** Which trade the switch (radios named "trade") is on, followed as it changes. Null until the page is running. */
export function useCheckedTrade(): TradeId | null {
  const [id, setId] = useState<TradeId | null>(null)
  useEffect(() => {
    const read = () => setId((document.querySelector<HTMLInputElement>('input[name="trade"]:checked')?.id.slice(2) as TradeId | undefined) ?? 'lawn')
    read()
    document.addEventListener('change', read)
    return () => document.removeEventListener('change', read)
  }, [])
  return id
}
