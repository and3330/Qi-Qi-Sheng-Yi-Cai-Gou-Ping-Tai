import { useState } from "react";
import { Link, useLocation } from "wouter";
import { useRegister, getGetMeQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { ArrowLeft, User, AlertCircle, Phone } from "lucide-react";
import { PasswordInput } from "@/components/PasswordInput";

export default function SignUpPage() {
  const [, setLocation] = useLocation();
  const { mutateAsync: register, isPending } = useRegister();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  const searchParams = new URLSearchParams(window.location.search);
  const typeParam = searchParams.get("type");
  const tier = typeParam === "hospital" ? "hospital" : typeParam === "clinic" ? "clinic" : "consumer";

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username || username.length < 3) {
      setErrorMsg("帳號需至少 3 字元");
      return;
    }
    if (!password || password.length < 8) {
      setErrorMsg("密碼需至少 8 碼");
      return;
    }
    if (password !== confirmPassword) {
      setErrorMsg("兩次密碼輸入不一致");
      return;
    }
    if (!name) {
      setErrorMsg("請輸入姓名");
      return;
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setErrorMsg("Email 格式不正確");
      return;
    }
    
    if (!agreed) {
      setErrorMsg("請先閱讀並勾選同意服務條款與隱私權政策");
      return;
    }

    setErrorMsg("");
    try {
      await register({ data: { username, password, name, phone, email: email.trim() || null, tier: tier as any, agreedToTerms: true } });
      await queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
      toast(
        tier === "consumer"
          ? { title: "註冊成功" }
          : { title: "註冊成功，身份審核中", description: "審核通過前會先顯示一般價格，通過後自動切換為專屬價格。" },
      );
      setLocation("/");
    } catch (err: any) {
      setErrorMsg(err?.data?.error || err?.response?.data?.error || "註冊失敗，請確認資料格式");
    }
  };

  const fieldLabel = "text-base font-medium text-gray-800";
  const hint = "text-sm text-gray-600";
  const required = <span className="ml-1 text-sm font-normal text-destructive">必填</span>;
  const optional = <span className="ml-1 text-sm font-normal text-gray-600">可以不填</span>;

  return (
    <div className="flex min-h-[80dvh] items-start justify-center bg-gray-50 px-4 py-8">
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-lg">
        <div className="sf-band relative px-6 py-7 text-white">
          <Link href="/sign-in" aria-label="回登入頁" className="absolute left-2 top-2 flex h-11 w-11 items-center justify-center rounded-full text-white/90 hover:bg-white/15">
            <ArrowLeft size={22} />
          </Link>
          <div className="flex flex-col items-center">
            <div className="mb-3 flex h-16 w-16 items-center justify-center overflow-hidden rounded-full bg-white shadow-sm">
              <img src="/images/brand/logo-mark.png" alt="" className="h-full w-full object-cover" />
            </div>
            <h1 className="text-2xl font-bold">
              {tier === "hospital" ? "醫院院所會員註冊" : tier === "clinic" ? "診所／藥局會員註冊" : "註冊會員"}
            </h1>
            <p className="mt-1 text-base text-white/90">填好下面的資料就能開始下單</p>
          </div>
        </div>

        <form onSubmit={handleRegister} className="space-y-5 p-6" noValidate>
          {tier !== "consumer" && (
            <p className="rounded-xl bg-amber-50 p-3 text-base leading-relaxed text-amber-900" data-testid="text-signup-tier-note">
              {tier === "hospital" ? "醫院院所" : "診所／藥局"}身份需要平台審核。審核通過前會先顯示一般價格，通過後自動切換為專屬價格。
            </p>
          )}

          <div className="space-y-2">
            <label htmlFor="signup-username" className={fieldLabel}>帳號{required}</label>
            <div className="relative">
              <User className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" size={20} aria-hidden />
              <Input
                id="signup-username"
                name="username"
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="h-12 rounded-xl pl-11 text-base"
                value={username}
                onChange={e => setUsername(e.target.value)}
                data-testid="input-signup-username"
              />
            </div>
            <p className={hint}>3 到 30 個英文字母或數字，之後登入要用。</p>
          </div>

          <div className="space-y-2">
            <label htmlFor="signup-password" className={fieldLabel}>密碼{required}</label>
            <PasswordInput
              id="signup-password"
              name="new-password"
              autoComplete="new-password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              data-testid="input-signup-password"
            />
            <p className={hint}>至少 8 碼。</p>
          </div>

          <div className="space-y-2">
            <label htmlFor="signup-confirm" className={fieldLabel}>再輸入一次密碼{required}</label>
            <PasswordInput
              id="signup-confirm"
              name="confirm-password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={e => setConfirmPassword(e.target.value)}
              data-testid="input-signup-confirm"
            />
            {confirmPassword.length > 0 && password !== confirmPassword && (
              <p className="text-sm font-medium text-destructive" data-testid="text-signup-mismatch">兩次輸入的密碼不一樣。</p>
            )}
          </div>

          <div className="space-y-2">
            <label htmlFor="signup-name" className={fieldLabel}>姓名{required}</label>
            <div className="relative">
              <User className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" size={20} aria-hidden />
              <Input
                id="signup-name"
                name="name"
                type="text"
                autoComplete="name"
                placeholder="收件時用的真實姓名"
                className="h-12 rounded-xl pl-11 text-base"
                value={name}
                onChange={e => setName(e.target.value)}
                data-testid="input-signup-name"
              />
            </div>
          </div>

          <div className="space-y-2">
            <label htmlFor="signup-phone" className={fieldLabel}>聯絡電話{optional}</label>
            <div className="relative">
              <Phone className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" size={20} aria-hidden />
              <Input
                id="signup-phone"
                name="tel"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                placeholder="例如 0912345678"
                className="h-12 rounded-xl pl-11 text-base"
                value={phone}
                onChange={e => setPhone(e.target.value)}
                data-testid="input-signup-phone"
              />
            </div>
          </div>

          <div className="space-y-2">
            <label htmlFor="signup-email" className={fieldLabel}>Email{optional}</label>
            <Input
              id="signup-email"
              name="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              className="h-12 rounded-xl text-base"
              value={email}
              onChange={e => setEmail(e.target.value)}
              data-testid="input-signup-email"
            />
            <p className={hint}>忘記密碼時，重設的信會寄到這裡。</p>
          </div>

          <div className="flex items-start gap-3 rounded-xl bg-gray-50 p-3">
            <Checkbox
              id="signup-agree"
              checked={agreed}
              onCheckedChange={(v) => setAgreed(v === true)}
              className="mt-0.5 h-6 w-6"
              data-testid="checkbox-signup-agree"
            />
            <label htmlFor="signup-agree" className="text-base leading-relaxed text-gray-800">
              我已閱讀並同意
              <Link href="/terms" target="_blank" className="mx-0.5 font-medium text-primary underline underline-offset-2">服務條款</Link>
              與
              <Link href="/privacy" target="_blank" className="mx-0.5 font-medium text-primary underline underline-offset-2">隱私權政策</Link>
              。未滿十八歲者需由法定代理人同意。
            </label>
          </div>

          {errorMsg && (
            <div role="alert" className="flex items-start gap-2 rounded-xl bg-destructive/10 p-3 text-base text-destructive" data-testid="text-signup-error">
              <AlertCircle size={20} className="mt-0.5 shrink-0" />
              {errorMsg}
            </div>
          )}

          <Button type="submit" className="h-14 w-full rounded-xl text-lg font-bold" disabled={isPending} data-testid="button-signup-submit">
            {isPending ? "註冊中..." : "註冊"}
          </Button>
        </form>

        <div className="border-t border-gray-100 bg-gray-50 p-5 text-center">
          <span className="text-base text-gray-700">已經有帳號了嗎？</span>
          <Link href="/sign-in" className="ml-1 inline-flex h-11 items-center px-2 text-base font-bold text-primary underline underline-offset-4">
            登入
          </Link>
        </div>
      </div>
    </div>
  );
}
