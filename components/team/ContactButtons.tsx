import { ACTION_COLORS, type ActionColor } from '@/lib/action-colors'
import { cn } from '@/lib/cn'
import { mailtoHref, telHref } from '@/lib/format'

function Action({ href, label, who, color }: { href: string; label: string; who: string; color: ActionColor }) {
  return (
    <a href={href} aria-label={`${label} ${who}`} className={cn('inline-flex min-h-[48px] flex-1 items-center justify-center rounded-ui px-3 text-base font-semibold', ACTION_COLORS[color])}>
      {label}
    </a>
  )
}

/** One-tap Call / Text / Email. Only what there is a number or address for; an extension is shown elsewhere but not dialled. */
export function ContactButtons({ name, phone, email }: { name: string; phone: string | null; email: string | null }) {
  const tel = telHref(phone?.split(/ext|x|#/i)[0])
  const mail = mailtoHref(email)
  if (!tel && !mail) return null
  return (
    <div className="flex gap-2">
      {tel ? <Action href={tel} label="Call" who={name} color="call" /> : null}
      {tel ? <Action href={tel.replace(/^tel:/, 'sms:')} label="Text" who={name} color="text" /> : null}
      {mail ? <Action href={mail} label="Email" who={name} color="email" /> : null}
    </div>
  )
}
