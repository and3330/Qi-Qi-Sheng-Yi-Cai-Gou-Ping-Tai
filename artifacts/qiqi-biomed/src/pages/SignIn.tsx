import { useState } from "react";
import { Link, useLocation } from "wouter";
import { useLogin, getGetMeQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { ArrowLeft, User, AlertCircle } from "lucide-react";
import { PasswordInput } from "@/components/PasswordInput";

export default function SignInPage() {
  const [, setLocation] = useLocation();
  const { mutateAsync: login, isPending } = useLogin();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username || !password) {
      setErrorMsg("請輸入帳號與密碼");
      return;
    }
    
    setErrorMsg("");
    try {
      await login({ data: { username, password } });
      await queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
      toast({ title: "登入成功" });
      setLocation("/");
    } catch (err: any) {
      setErrorMsg(err?.data?.error || err?.response?.data?.error || "登入失敗，請檢查帳號和密碼有沒有打錯");
    }
  };

  return (
    <div className="flex min-h-[80dvh] items-start justify-center bg-gray-50 px-4 py-8 sm:items-center">
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-lg">
        <div className="sf-band relative px-6 py-7 text-white">
          <Link href="/" aria-label="回首頁" className="absolute left-2 top-2 flex h-11 w-11 items-center justify-center rounded-full text-white/90 hover:bg-white/15">
            <ArrowLeft size={22} />
          </Link>
          <div className="flex flex-col items-center">
            <div className="mb-3 flex h-16 w-16 items-center justify-center overflow-hidden rounded-full bg-white shadow-sm">
              <img src="/images/brand/logo-mark.png" alt="" className="h-full w-full object-cover" />
            </div>
            <h1 className="text-2xl font-bold">會員登入</h1>
            <p className="mt-1 text-base text-white/90">登入後可以下單、查訂單</p>
          </div>
        </div>

        <form onSubmit={handleLogin} className="space-y-5 p-6" noValidate>
          {errorMsg && (
            <div role="alert" className="flex items-start gap-2 rounded-xl bg-destructive/10 p-3 text-base text-destructive" data-testid="text-signin-error">
              <AlertCircle size={20} className="mt-0.5 shrink-0" />
              {errorMsg}
            </div>
          )}

          <div className="space-y-2">
            <label htmlFor="signin-username" className="text-base font-medium text-gray-800">帳號</label>
            <div className="relative">
              <User className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" size={20} aria-hidden />
              <Input
                id="signin-username"
                name="username"
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="請輸入帳號"
                className="h-12 rounded-xl pl-11 text-base"
                value={username}
                onChange={e => setUsername(e.target.value)}
                data-testid="input-signin-username"
              />
            </div>
          </div>

          <div className="space-y-2">
            <label htmlFor="signin-password" className="text-base font-medium text-gray-800">密碼</label>
            <PasswordInput
              id="signin-password"
              name="password"
              autoComplete="current-password"
              placeholder="請輸入密碼"
              value={password}
              onChange={e => setPassword(e.target.value)}
              data-testid="input-signin-password"
            />
          </div>

          <Button type="submit" className="h-14 w-full rounded-xl text-lg font-bold" disabled={isPending} data-testid="button-signin-submit">
            {isPending ? "登入中..." : "登入"}
          </Button>

          <div className="text-center">
            <Link href="/forgot-password" className="inline-flex h-11 items-center px-3 text-base font-medium text-primary underline underline-offset-4" data-testid="link-forgot-password">
              忘記密碼？
            </Link>
          </div>
        </form>

        <div className="border-t border-gray-100 bg-gray-50 p-5 text-center">
          <p className="mb-3 text-base text-gray-700">還沒有帳號嗎？</p>
          <Link href="/sign-up" className="flex h-12 items-center justify-center rounded-xl border border-primary/50 bg-white text-base font-bold text-primary" data-testid="link-signin-signup">
            免費註冊
          </Link>
        </div>
      </div>
    </div>
  );
}
