import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '@/lib/cn'

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-ui text-ui-sm font-semibold transition-[color,background-color,border-color,transform] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent motion-safe:active:scale-[0.98] focus-visible:ring-offset-2 disabled:pointer-events-none disabled:cursor-not-allowed',
  {
    variants: {
      variant: {
        // Disabled = muted fill + dark ink text (about 11:1 on gray-200), never opacity on the text. Pinned by __tests__/button-disabled.test.tsx.
        primary: 'look-btn-primary bg-brand-700 text-white hover:bg-brand-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400',
        secondary: 'look-btn-secondary border border-[var(--ui-line-strong,#cfccc4)] bg-surface text-ink hover:bg-inset disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300',
        ghost: 'text-ink hover:bg-inset disabled:bg-gray-200 disabled:text-ink',
        danger: 'bg-danger text-white hover:bg-red-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400',
      },
      size: {
        lg: 'min-h-12 px-6 py-2.5 text-ui-lg font-semibold',
        md: 'min-h-tap px-4 py-2',
        sm: 'min-h-tap px-3 py-1.5',
        icon: 'min-h-tap min-w-tap',
      },
    },
    defaultVariants: { variant: 'primary', size: 'md' },
  }
)

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean
  loading?: boolean
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild, loading, disabled, children, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button'
    return (
      <Comp ref={ref} className={cn(buttonVariants({ variant, size }), className)} disabled={disabled || loading} aria-busy={loading || undefined} {...props}>
        {children}
      </Comp>
    )
  }
)
Button.displayName = 'Button'
export { buttonVariants }
