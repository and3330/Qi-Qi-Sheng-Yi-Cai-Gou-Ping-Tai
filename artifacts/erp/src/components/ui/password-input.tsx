import * as React from "react";
import { Eye, EyeOff } from "lucide-react";

import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";

/**
 * 密碼輸入框：右邊有一個眼睛，點一下顯示打的字，再點一下藏起來（老闆 2026-12-04）。
 * 用法和 Input 一樣，不用再給 type。
 */
const PasswordInput = React.forwardRef<HTMLInputElement, Omit<React.ComponentProps<"input">, "type">>(
  ({ className, disabled, ...props }, ref) => {
    const [visible, setVisible] = React.useState(false);
    return (
      <div className="relative">
        <Input ref={ref} type={visible ? "text" : "password"} disabled={disabled} className={cn("pr-11", className)} {...props} />
        <button
          type="button"
          // 不搶走輸入框的焦點，手機鍵盤才不會收起來
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setVisible((value) => !value)}
          disabled={disabled}
          aria-label={visible ? "隱藏密碼" : "顯示密碼"}
          aria-pressed={visible}
          title={visible ? "隱藏密碼" : "顯示密碼"}
          data-testid="button-toggle-password"
          className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
        >
          {visible ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
        </button>
      </div>
    );
  },
);
PasswordInput.displayName = "PasswordInput";

export { PasswordInput };
