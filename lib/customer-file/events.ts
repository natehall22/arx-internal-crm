/**
 * Customer File usage log (migration 202612020010): a fixed list of what can be logged, nothing else. No customer, deal or job
 * id and no free text ever goes in; only the company, the person, the kind and one of these keys. Client-safe (the writer
 * is app/api/file-events).
 */
export const FILE_EVENT_KINDS = ['section_open', 'section_close', 'quick_action'] as const
export type FileEventKind = (typeof FILE_EVENT_KINDS)[number]
export const FILE_EVENT_KEYS = ['overview', 'sales', 'job', 'money', 'files', 'log_call', 'add_note', 'send_quote', 'remind', 'send_form', 'edit_phone', 'edit_email'] as const
export type FileEventKey = (typeof FILE_EVENT_KEYS)[number]

export function isFileEvent(event: unknown, key: unknown): event is FileEventKind {
  return (FILE_EVENT_KINDS as readonly string[]).includes(String(event)) && (FILE_EVENT_KEYS as readonly string[]).includes(String(key))
}

/** Fire and forget: never blocks or breaks the screen. `sendBeacon`-style fetch with keepalive. */
export function logFileEvent(event: FileEventKind, key: FileEventKey): void {
  try {
    void fetch('/api/file-events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event, key }), keepalive: true }).catch(() => {})
  } catch {
    // measurement must never get in the way
  }
}
