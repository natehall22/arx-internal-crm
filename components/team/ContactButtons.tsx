import { Mail, MessageSquare, Phone, type LucideIcon } from 'lucide-react'

import { ACTION_COLORS, type ActionColor } from '@/lib/action-colors'
import { cn } from '@/lib/cn'
import { mailtoHref, telHref } from '@/lib/format'

function Action({ href, label, who, color, icon: Icon }: { href: string; label: string; who: string; color: ActionColor; icon: LucideIcon }) {
  return (
    <a href={href} aria-label={`${label} ${who}`} className={cn('inline-flex min-h-[60px] flex-1 flex-col items-center justify-center gap-1 rounded-ui px-3 text-ui-base font-semibold', ACTION_COLORS[color])}>
      <Icon aria-hidden className="h-5 w-5" />
      {label}
    </a>
  )
}

/** What a tap can dial or write to; an extension is shown elsewhere but not dialled. */
export const dialHref = (phone: string | null) => telHref(phone?.split(/ext|x|#/i)[0])

/** One-tap Call / Text / Email on a profile. Only what there is a number or address for. */
export function ContactButtons({ name, phone, email }: { name: string; phone: string | null; email: string | null }) {
  const tel = dialHref(phone)
  const mail = mailtoHref(email)
  if (!tel && !mail) return null
  return (
    <div className="flex gap-2">
      {tel ? <Action href={tel} label="Call" who={name} color="call" icon={Phone} /> : null}
      {tel ? <Action href={tel.replace(/^tel:/, 'sms:')} label="Text" who={name} color="text" icon={MessageSquare} /> : null}
      {mail ? <Action href={mail} label="Email" who={name} color="email" icon={Mail} /> : null}
    </div>
  )
}
