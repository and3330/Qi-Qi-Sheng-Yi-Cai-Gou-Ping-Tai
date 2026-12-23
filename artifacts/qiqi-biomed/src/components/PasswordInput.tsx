import { useState, type ComponentProps } from "react";
import { Eye, EyeOff, Lock } from "lucide-react";
import { Input } from "@/components/ui/input";

/** 密碼欄位：右邊有一顆「顯示／隱藏」按鈕，讓人看得到自己打了什麼。 */
export function PasswordInput({ className = "", ...props }: Omit<ComponentProps<typeof Input>, "type">) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <Lock className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" size={20} aria-hidden />
      <Input {...props} type={show ? "text" : "password"} className={`h-12 rounded-xl pl-11 pr-24 text-base ${className}`} />
      <button
        type="button"
        onClick={() => setShow((v) => !v)}
        aria-pressed={show}
        className="absolute right-1 top-1/2 flex h-10 -translate-y-1/2 items-center gap-1 rounded-lg px-2 text-sm font-medium text-primary hover:bg-primary/10"
      >
        {show ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
        {show ? "隱藏" : "顯示"}
      </button>
    </div>
  );
}
