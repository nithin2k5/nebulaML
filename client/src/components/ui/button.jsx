import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva } from "class-variance-authority"

import { cn } from "@/lib/utils"

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded text-[15px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0 [&_.lucide-arrow-right]:transition-transform hover:[&_.lucide-arrow-right]:translate-x-1 [@media(pointer:coarse)]:min-h-11",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground hover:bg-deep active:bg-navy",
        destructive:
          "bg-destructive text-white hover:bg-red-900",
        outline:
          "border border-input bg-card text-foreground hover:border-primary hover:text-primary",
        secondary:
          "bg-ice text-deep hover:bg-[#cbdaff]",
        ghost: "text-muted-foreground hover:bg-accent hover:text-primary",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-11 px-[18px]",
        sm: "h-9 px-3 text-sm",
        lg: "h-[52px] justify-between px-5 text-base",
        icon: "h-9 w-9 [@media(pointer:coarse)]:min-w-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

const Button = React.forwardRef(({ className, variant, size, asChild = false, ...props }, ref) => {
  const Comp = asChild ? Slot : "button"
  return (
    <Comp
      className={cn(buttonVariants({ variant, size, className }))}
      ref={ref}
      {...props} />
  )
})
Button.displayName = "Button"

export { Button, buttonVariants }
