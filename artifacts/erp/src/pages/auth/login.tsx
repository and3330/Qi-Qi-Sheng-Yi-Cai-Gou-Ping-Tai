import { PasswordInput } from "@/components/ui/password-input";
import { postLoginPath } from "@/lib/post-login";
import { useState, useEffect } from "react";
import { Link, useLocation } from "wouter";
import { useAuth } from "@/contexts/auth-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Loader2 } from "lucide-react";
import { useDemoMode } from "@/hooks/use-demo-mode";
import { companyCodeValidationMessage, normalizeCompanyCode } from "@/lib/company-code";

/** 「記住這個使用者」只記公司編碼和帳號，存在這台電腦的瀏覽器裡；密碼不會存 */
const REMEMBER_KEY = "erp-remembered-login";
function readRemembered(): { companyCode: string; username: string } | null {
  try {
    const saved = JSON.parse(localStorage.getItem(REMEMBER_KEY) || "null");
    return saved && typeof saved.companyCode === "string" && typeof saved.username === "string" ? saved : null;
  } catch { return null; }
}

export default function LoginPage() {
  const demoMode = useDemoMode();
  const { user, login, loading, needsSetup: shopNeedsSetup, authError, connectShop } = useAuth();
  const [, navigate] = useLocation();
  const [remembered] = useState(readRemembered);
  const [companyCode, setCompanyCode] = useState(remembered?.companyCode ?? "");
  const [username, setUsername] = useState(remembered?.username ?? "");
  const [remember, setRemember] = useState(!!remembered);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // 七期網站只有一家公司：還沒建立時才顯示「首次設定」
  const [needsSetup, setNeedsSetup] = useState(false);
  // 公司已經建立：公司編碼自動帶入，登入只要輸入帳號密碼
  const [singleCompany, setSingleCompany] = useState(false);
  useEffect(() => {
    fetch("/erp-api/public/setup-state").then(r => r.ok ? r.json() : null).then(d => { setNeedsSetup(!!d?.needsSetup); if (d?.companyCode) { setCompanyCode(d.companyCode); setSingleCompany(true); } }).catch(() => {});
  }, []);

  useEffect(() => { if (!loading && user) navigate(postLoginPath()); }, [user, loading, navigate]);
  useEffect(() => { if (!loading && !user && shopNeedsSetup) navigate("/signup"); }, [loading, user, shopNeedsSetup, navigate]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const companyCodeError = companyCodeValidationMessage(companyCode);
    if (companyCodeError) {
      setError(companyCodeError);
      return;
    }
    setSubmitting(true);
    try {
      await login(normalizeCompanyCode(companyCode), username.trim(), password);
      // 登入成功才記；沒勾就把之前記的清掉
      try {
        if (remember) localStorage.setItem(REMEMBER_KEY, JSON.stringify({ companyCode: normalizeCompanyCode(companyCode), username: username.trim() }));
        else localStorage.removeItem(REMEMBER_KEY);
      } catch { /* 瀏覽器不給存就算了，不影響登入 */ }
      navigate(postLoginPath());
    } catch (err: any) {
      setError(err.message || "登入失敗");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-[100dvh] flex flex-col items-center justify-center bg-background md:bg-muted/30 p-4 md:p-8 pt-safe-top pb-safe">
      <div className="w-full max-w-sm flex-1 flex flex-col justify-center">
        <div className="mb-8 flex flex-col items-center">
          <img src={`${import.meta.env.BASE_URL}logo.png`} alt="七期生醫" className="w-20 h-20 object-contain mb-6" />
          <h1 className="text-2xl md:text-xl font-bold text-center">七期生醫</h1>
          <div className="text-center text-sm text-muted-foreground mt-2">企業管理系統登入</div>
          {!demoMode && !remembered && (
            <div className="mt-4 w-full rounded-xl border border-primary/20 bg-primary/5 text-sm text-center px-4 py-3">
              <div className="font-semibold mb-0.5">想先看看？用共用試用帳號</div>
              <div>公司編碼 <span className="font-mono font-bold">12345678</span>・帳號 <span className="font-mono font-bold">demo</span>・密碼 <span className="font-mono font-bold">demo</span></div>
              <button
                type="button"
                className="mt-2 min-h-11 md:min-h-0 text-primary font-medium hover:underline"
                onClick={() => { setCompanyCode("12345678"); setUsername("demo"); setPassword("demo"); }}
                data-testid="button-fill-demo"
              >
                幫我填好
              </button>
              <div className="text-xs mt-1 text-muted-foreground">大家共用同一份資料，請不要輸入真實的公司或個人資料</div>
            </div>
          )}
          {demoMode && (
            <div className="mt-4 w-full rounded-xl border border-amber-300 bg-amber-50 text-amber-800 text-sm text-center px-4 py-3">
              <div className="font-semibold mb-0.5">展示環境</div>
              <div>帳號 <span className="font-mono font-bold">test</span>／密碼 <span className="font-mono font-bold">test</span></div>
              <div className="text-xs mt-1 text-amber-700">公司編碼請依展示邀請資訊輸入</div>
              <div className="text-xs mt-1 text-amber-700">資料皆為虛構，每日凌晨自動重置</div>
            </div>
          )}
        </div>
        
        <Card className="border-0 shadow-none bg-transparent md:border md:shadow-sm md:bg-card">
          <CardContent className="p-0 md:p-6">
            <div className="space-y-3 mb-6">
              <p className="text-sm text-muted-foreground">商城管理者可沿用商城登入，以公司最高權限進入 ERP；ERP 獨立帳號請使用下方表單。</p>
              <Button type="button" variant="outline" className="w-full" disabled={submitting || loading} onClick={async () => {
                setSubmitting(true); setError(null);
                try { await connectShop(); }
                catch (err) { setError(err instanceof Error ? err.message : "無法接續商城登入"); }
                finally { setSubmitting(false); }
              }}>使用商城管理者登入</Button>
              <a href="/sign-in" className="text-sm text-primary underline">前往商城登入</a>
              {authError && <p role="alert" className="text-sm text-destructive">{authError}</p>}
            </div>
            <form onSubmit={submit} className="space-y-5">
              <div className={singleCompany ? "hidden" : "space-y-1.5"}>
                <Label htmlFor="companyCode" className="text-muted-foreground md:text-foreground">公司編碼（統編）</Label>
                <Input
                  id="companyCode"
                  value={companyCode}
                  onChange={e => setCompanyCode(e.target.value)}
                  autoFocus
                  required
                  inputMode="numeric"
                  maxLength={8}
                  autoComplete="organization"
                  aria-describedby="company-code-hint"
                  data-testid="input-company-code"
                  className="h-12 md:h-10 text-base rounded-xl md:rounded-md bg-muted/50 border-transparent focus-visible:bg-background focus-visible:border-primary"
                />
                <p id="company-code-hint" className="text-xs text-muted-foreground">請輸入 8 位半形數字，前方的 0 也需輸入。</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="username" className="text-muted-foreground md:text-foreground">帳號</Label>
                <Input id="username" value={username} onChange={e => setUsername(e.target.value)} required autoComplete="username" className="h-12 md:h-10 text-base rounded-xl md:rounded-md bg-muted/50 border-transparent focus-visible:bg-background focus-visible:border-primary" />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="password" className="text-muted-foreground md:text-foreground">密碼</Label>
                  <Link href="/forgot-password" className="text-sm font-medium text-primary hover:underline" data-testid="link-forgot-password">忘記密碼？</Link>
                </div>
                <PasswordInput id="password" value={password} onChange={e => setPassword(e.target.value)} required autoComplete="current-password" autoFocus={!!remembered} className="h-12 md:h-10 text-base rounded-xl md:rounded-md bg-muted/50 border-transparent focus-visible:bg-background focus-visible:border-primary" />
              </div>
              <label className="flex min-h-11 items-center gap-2 text-sm md:min-h-0" htmlFor="remember-user">
                <input id="remember-user" type="checkbox" className="h-4 w-4" checked={remember} onChange={e => setRemember(e.target.checked)} data-testid="checkbox-remember-user" />
                <span>記住這個使用者<span className="ml-1 text-xs text-muted-foreground">（下次自動帶出公司編碼和帳號，密碼不會記）</span></span>
              </label>
              {error && <div className="text-sm text-destructive font-medium p-3 bg-destructive/10 rounded-lg" role="alert">{error}</div>}
              <Button type="submit" className="w-full h-12 md:h-10 text-base rounded-xl md:rounded-md shadow-md active:scale-95 transition-transform touch-manipulation mt-2" disabled={submitting}>
                {submitting ? <Loader2 className="mr-2 h-5 w-5 animate-spin" /> : null}
                登入系統
              </Button>
              {needsSetup && (
                <div className="text-center text-sm text-muted-foreground pt-1">
                  第一次使用？<Link href="/signup" className="text-primary font-medium hover:underline" data-testid="link-signup">設定 ERP 公司資料</Link>
                </div>
              )}
            </form>
          </CardContent>
        </Card>
      </div>
      <div className="text-xs text-muted-foreground/50 pb-4 text-center">
        &copy; {new Date().getFullYear()} 七期生醫
      </div>
    </div>
  );
}
