import { PasswordInput } from "@/components/ui/password-input";
import { useState, useEffect } from "react";
import { useLocation } from "wouter";
import { useAuth } from "@/contexts/auth-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Loader2, Sparkles } from "lucide-react";
import { companyCodeValidationMessage, normalizeCompanyCode } from "@/lib/company-code";

export default function SignupPage() {
  const { user, loading, refresh, shopAdmin, needsSetup, authError } = useAuth();
  const [, navigate] = useLocation();
  const [form, setForm] = useState({ companyName: "", companyCode: "", contactEmail: "" });
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => { if (!loading && user) navigate("/"); }, [user, loading, navigate]);
  useEffect(() => {
    if (shopAdmin?.email) setForm(f => ({ ...f, contactEmail: f.contactEmail || shopAdmin.email || "" }));
  }, [shopAdmin]);

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const companyCodeError = companyCodeValidationMessage(form.companyCode);
    if (companyCodeError) { setError(companyCodeError); return; }
    setSubmitting(true);
    try {
      const res = await fetch(`/erp-api/public/signup`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyName: form.companyName, companyCode: normalizeCompanyCode(form.companyCode), contactEmail: form.contactEmail,
          displayName: shopAdmin?.name || shopAdmin?.username,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(data.error || "註冊失敗，請稍後再試"); return; }
      await refresh();
      navigate("/");
    } catch {
      setError("網路錯誤，請稍後再試");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-[100dvh] flex flex-col items-center justify-center bg-background md:bg-muted/30 p-4 md:p-8 pt-safe-top pb-safe">
      <div className="w-full max-w-sm flex-1 flex flex-col justify-center">
        <div className="mb-8 flex flex-col items-center">
          <div className="w-14 h-14 rounded-2xl bg-primary/10 text-primary flex items-center justify-center mb-4">
            <Sparkles className="w-7 h-7" />
          </div>
          <h1 className="text-2xl font-bold text-center">首次設定 七期生醫 ERP</h1>
          <div className="text-center text-sm text-muted-foreground mt-2">
            設定公司資料（只需要做一次），沿用商城管理者登入並取得公司最高權限。
          </div>
        </div>

        <Card className="border-0 shadow-none bg-transparent md:border md:shadow-sm md:bg-card">
          <CardContent className="p-0 md:p-6">
            {loading ? <p role="status">正在確認商城管理者身分…</p> : !shopAdmin || !needsSetup ? (
              <div className="space-y-4">
                <p role="alert">{authError || "首次設定僅限商城管理者。請先登入商城，再回到 ERP；已建立公司則請直接登入。"}</p>
                <a href="/sign-in" className="block text-primary underline">前往商城登入</a>
                <a href="/erp/login" className="block text-primary underline">返回 ERP 登入</a>
              </div>
            ) : <>
            <p className="text-sm text-muted-foreground mb-4">目前商城管理者：{shopAdmin.name || shopAdmin.username}。不需另設 ERP 密碼。</p>
            <form onSubmit={submit} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="companyName">公司名稱</Label>
                <Input id="companyName" value={form.companyName} onChange={set("companyName")} required autoFocus className="h-11" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="companyCode">公司編碼（統編）</Label>
                <Input
                  id="companyCode"
                  value={form.companyCode}
                  onChange={set("companyCode")}
                  required
                  inputMode="numeric"
                  maxLength={8}
                  autoComplete="organization"
                  aria-describedby="signup-company-code-hint"
                  data-testid="input-signup-company-code"
                  className="h-11"
                />
                <p id="signup-company-code-hint" className="text-xs text-muted-foreground">8 位半形數字；若開頭為 0，請保留輸入。</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="contactEmail">聯絡 Email</Label>
                <Input id="contactEmail" type="email" value={form.contactEmail} onChange={set("contactEmail")} required className="h-11" />
              </div>
              {error && <div className="text-sm text-destructive font-medium p-3 bg-destructive/10 rounded-lg" role="alert">{error}</div>}
              <Button type="submit" className="w-full h-11 text-base mt-2" disabled={submitting}>
                {submitting ? <Loader2 className="mr-2 h-5 w-5 animate-spin" /> : null}
                建立公司帳戶
              </Button>
              <div className="text-center text-sm text-muted-foreground">
                已有帳號？<a href="login" className="text-primary font-medium hover:underline">前往登入</a>
              </div>
            </form>
            </>}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
