import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { Loader2 } from "lucide-react"

import { cn } from "@/lib/utils"
import { lastWriteId, writesSince } from "@/lib/write-activity"

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0" +
" hover-elevate active-elevate-2",
  {
    variants: {
      variant: {
        default:
           // @replit: no hover, and add primary border
           "bg-primary text-primary-foreground border border-primary-border",
        destructive:
          "bg-destructive text-destructive-foreground shadow-sm border-destructive-border",
        outline:
          // @replit Shows the background color of whatever card / sidebar / accent background it is inside of.
          // Inherits the current text color. Uses shadow-xs. no shadow on active
          // No hover state
          " border [border-color:var(--button-outline)] shadow-xs active:shadow-none ",
        secondary:
          // @replit border, no hover, no shadow, secondary border.
          "border bg-secondary text-secondary-foreground border border-secondary-border ",
        // @replit no hover, transparent border
        ghost: "border border-transparent",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        // @replit changed sizes
        default: "min-h-9 px-4 py-2",
        sm: "min-h-8 rounded-md px-3 text-xs",
        lg: "min-h-10 rounded-md px-8",
        icon: "h-9 w-9",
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
  /** 外部指定「處理中」：鎖住按鈕並轉圈圈 */
  loading?: boolean
}

// 點下去後等多久內送出的寫入請求算是這一下點出來的（表單會先驗證欄位再送出）
const CLICK_WINDOW_MS = 50

/**
 * 每個按鈕點下去之後，只要這一下送出了寫入請求（存檔、送出、確認、刪除、過帳…），
 * 就自動鎖住按鈕並轉圈圈，直到伺服器回應，避免使用者以為沒點到又連點（老闆 2026-12-06）。
 * 不用每一頁各自處理；onClick 回傳 Promise 的也會等它結束。
 */
const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, loading = false, onClick, disabled, children, ...props }, ref) => {
    const [pending, setPending] = React.useState(false)
    const mounted = React.useRef(true)
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
    const busy = loading || pending

    const handleClick = React.useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
      if (busy) { event.preventDefault(); return }
      const since = lastWriteId()
      let result: unknown
      try {
        result = onClick?.(event)
      } finally {
        const own = result && typeof (result as Promise<unknown>).then === "function" ? (result as Promise<unknown>) : null
        if (own) setPending(true)
        setTimeout(() => {
          const writes = writesSince(since)
          if (!own && !writes) return
          if (!mounted.current) return
          setPending(true)
          Promise.all([own?.catch(() => undefined), writes]).finally(() => { if (mounted.current) setPending(false) })
        }, CLICK_WINDOW_MS)
      }
    }, [busy, onClick])

    if (asChild) {
      return (
        <Slot className={cn(buttonVariants({ variant, size, className }))} ref={ref} onClick={onClick} {...props}>
          {children}
        </Slot>
      )
    }
    return (
      <button
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        disabled={disabled || busy}
        aria-busy={busy || undefined}
        onClick={handleClick}
        {...props}
      >
        {busy && size !== "icon" ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
        {busy && size === "icon" ? <Loader2 className="animate-spin" aria-hidden="true" /> : children}
      </button>
    )
  }
)
Button.displayName = "Button"

export { Button, buttonVariants }
