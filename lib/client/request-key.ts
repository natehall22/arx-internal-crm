/** One key per opened form: the server treats the same key as the same save, so a second tap or a retry adds nothing. Works where the browser has no `randomUUID` (an address without https). */
export const newRequestKey = (): string => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`)
