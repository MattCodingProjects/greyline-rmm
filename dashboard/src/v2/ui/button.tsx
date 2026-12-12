import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "src/v2/primitives/cn"

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-medium ring-offset-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950 focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0 dark:ring-offset-slate-950 dark:focus-visible:ring-slate-300",
  {
    variants: {
      variant: {
        default:
          'bg-gradient-to-b from-accent-light to-accent text-white ' +
          'shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_4px_14px_rgba(93,105,221,0.28)] ' +
          'hover:from-[#7d88f0] hover:to-[#6672e4]',
        secondary:
          'bg-white/[0.04] border border-white/[0.09] text-[#c9cbd0] hover:bg-white/[0.07]',
        outline:
          'bg-white/[0.04] border border-white/[0.09] text-[#c9cbd0] hover:bg-white/[0.07]',
        destructive:
          'border border-severity-crit/40 text-severity-crit bg-transparent hover:bg-severity-crit/10',
        'destructive-solid':
          'bg-severity-crit text-white hover:bg-[#e5555b]',   // ONLY for the final confirm in confirm dialogs
        ghost: 'text-ink-muted hover:text-ink-text hover:bg-white/[0.04]',
        link:  'text-accent-light underline-offset-4 hover:underline',
      },
      size: {
        default: "h-10 px-4 py-2",
        sm: "h-9 px-3",
        lg: "h-11 px-8",
        icon: "h-10 w-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button"
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    )
  }
)
Button.displayName = "Button"

export { Button, buttonVariants }
