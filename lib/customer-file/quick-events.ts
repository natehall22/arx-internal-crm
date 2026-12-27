'use client'

import { useEffect, useRef } from 'react'

import { logFileEvent, type FileEventKey } from '@/lib/customer-file/events'

/**
 * The quick-action box does not own the sheets it opens (the log-contact and send-a-form dialogs live in FileActions, the notes in
 * the phone sheet / desktop rail): it fires one of these and whoever owns the thing opens it. Each firing is also counted
 * (lib/customer-file/events.ts: a fixed key, nothing about the customer).
 */
export type QuickAction = 'log_contact' | 'send_form' | 'open_notes'
const EVENT = 'file:quick-action'
const LOG_KEY: Record<QuickAction, FileEventKey> = { log_contact: 'log_call', send_form: 'send_form', open_notes: 'add_note' }

export function fireQuickAction(a: QuickAction): void {
  logFileEvent('quick_action', LOG_KEY[a])
  window.dispatchEvent(new CustomEvent<QuickAction>(EVENT, { detail: a }))
}

export function useQuickAction(action: QuickAction, handler: () => void): void {
  useEffect(() => {
    const on = (e: Event) => { if ((e as CustomEvent<QuickAction>).detail === action) handler() }
    window.addEventListener(EVENT, on)
    return () => window.removeEventListener(EVENT, on)
  }, [action, handler])
}

/** Lots were saved from the header's Add lots: the Properties card (if on screen) reloads its list. Not a counted quick action. */
const LOTS_EVENT = 'file:lots-changed'
export function fireLotsChanged(): void {
  window.dispatchEvent(new Event(LOTS_EVENT))
}
export function useLotsChanged(handler: () => void): void {
  // Held in a ref: the caller may pass a fresh function every render without re-subscribing.
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => {
    const on = () => ref.current()
    window.addEventListener(LOTS_EVENT, on)
    return () => window.removeEventListener(LOTS_EVENT, on)
  }, [])
}

/** An invoice was opened from the header (and may have been paid there): the Records rows' buttons reload. Not counted. */
const INVOICES_EVENT = 'file:invoices-changed'
export function fireInvoicesChanged(): void {
  window.dispatchEvent(new Event(INVOICES_EVENT))
}
export function useInvoicesChanged(handler: () => void): void {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => {
    const on = () => ref.current()
    window.addEventListener(INVOICES_EVENT, on)
    return () => window.removeEventListener(INVOICES_EVENT, on)
  }, [])
}
