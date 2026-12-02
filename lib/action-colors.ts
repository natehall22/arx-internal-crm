/**
 * The ONE home for the color of the action buttons (Customer File header, job customer row, Checkups, partner page), so
 * a color means the same action everywhere and people recognize it before reading. Calm tints, dark text (800/900 shade,
 * WCAG AA on the tint). Call green, Text blue, Email violet, Remind amber; Log contact and Edit stay neutral. Classes only: layout and size stay with the caller.
 */
export const ACTION_COLORS = {
  call: 'border border-green-300 bg-green-50 text-green-800 hover:bg-green-100',
  text: 'border border-blue-300 bg-blue-50 text-blue-800 hover:bg-blue-100',
  email: 'border border-violet-300 bg-violet-50 text-violet-800 hover:bg-violet-100',
  remind: 'border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100',
  neutral: 'border border-gray-300 bg-white text-[#2c2c2a] hover:bg-gray-50',
} as const

export type ActionColor = keyof typeof ACTION_COLORS
