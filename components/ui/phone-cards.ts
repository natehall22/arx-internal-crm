/**
 * Put on a `<table>` whose cells carry `data-label`: under 640px each row is a small card (the cell without a label is its title),
 * so no column is off the screen. Computer layout untouched. Lists with search and sort use the kit DataTable instead.
 */
export const PHONE_CARDS =
  'max-sm:block max-sm:[&_thead]:hidden max-sm:[&_tbody]:block max-sm:[&_tr]:block max-sm:[&_tr]:px-3 max-sm:[&_tr]:py-2 max-sm:[&_td]:flex max-sm:[&_td]:items-center max-sm:[&_td]:justify-between max-sm:[&_td]:gap-3 max-sm:[&_td]:px-0 max-sm:[&_td]:py-0.5 max-sm:[&_td]:text-right max-sm:[&_td]:before:shrink-0 max-sm:[&_td]:before:text-left max-sm:[&_td]:before:text-ink-muted max-sm:[&_td]:before:content-[attr(data-label)] max-sm:[&_td:not([data-label])]:block max-sm:[&_td:not([data-label])]:text-left'

/**
 * The same cards, kept up to iPad widths: for a table too wide to sit beside the sidebar there (its Actions column was off
 * to the right). Written out in full because Tailwind only builds class names it can read.
 */
export const TABLET_CARDS =
  'max-[1100px]:block max-[1100px]:[&_thead]:hidden max-[1100px]:[&_tbody]:block max-[1100px]:[&_tr]:block max-[1100px]:[&_tr]:px-3 max-[1100px]:[&_tr]:py-2 max-[1100px]:[&_td]:flex max-[1100px]:[&_td]:items-center max-[1100px]:[&_td]:justify-between max-[1100px]:[&_td]:gap-3 max-[1100px]:[&_td]:px-0 max-[1100px]:[&_td]:py-0.5 max-[1100px]:[&_td]:text-right max-[1100px]:[&_td]:before:shrink-0 max-[1100px]:[&_td]:before:text-left max-[1100px]:[&_td]:before:text-ink-muted max-[1100px]:[&_td]:before:content-[attr(data-label)] max-[1100px]:[&_td:not([data-label])]:block max-[1100px]:[&_td:not([data-label])]:text-left'

/** Put on a hand-written page or form: under 640px every control is a 44px target with 16px text (no zoom on focus). */
export const PHONE_FIELDS =
  'max-sm:[&_button]:min-h-tap max-sm:[&_button]:min-w-tap max-sm:[&_input:not([type=checkbox]):not([type=radio]):not([type=color])]:min-h-tap max-sm:[&_input]:text-base max-sm:[&_select]:min-h-tap max-sm:[&_select]:text-base max-sm:[&_textarea]:text-base'
