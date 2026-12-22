/**
 * The in-CRM AI assistant chat was retired 2026-12-22 (owner decision): AI is used from each person's own app through
 * the AI connector. Its old addresses answer 410 Gone to everyone and touch nothing. `ai_conversations` and
 * `ai_message_feedback` rows are kept as history.
 */
import { NextResponse } from 'next/server'

export const CHAT_RETIRED_MESSAGE = 'The AI assistant in the CRM has been retired. Use AI from your own app, such as Claude or ChatGPT.'

export function chatRetired() {
  return NextResponse.json({ error: CHAT_RETIRED_MESSAGE }, { status: 410 })
}
