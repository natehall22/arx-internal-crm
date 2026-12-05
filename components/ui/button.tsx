import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '@/lib/cn'

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-ui text-ui-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 disabled:pointer-events-none disabled:cursor-not-allowed',
  {
    variants: {
      variant: {
        // Disabled = clearly inactive but readable: gray-600 on gray-100 is 6.9:1 (never faded with opacity, which made it vanish).
        primary: 'bg-brand-700 text-white hover:bg-brand-800 disabled:bg-gray-100 disabled:text-gray-600 disabled:ring-1 disabled:ring-inset disabled:ring-gray-300',
        secondary: 'border border-surface-line bg-surface text-ink hover:bg-surface-subtle disabled:bg-gray-100 disabled:text-gray-600 disabled:border-gray-300',
        ghost: 'text-ink hover:bg-surface-subtle disabled:text-gray-600',
        danger: 'bg-danger text-white hover:bg-red-800 disabled:bg-gray-100 disabled:text-gray-600 disabled:ring-1 disabled:ring-inset disabled:ring-gray-300',
      },
      size: {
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
