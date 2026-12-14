import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { useAuth } from "@/contexts/auth-context";

interface BillingStatus {
  tenant: { status: string; isExempt: boolean };
  subscriptionActive: boolean;
  trialDaysLeft: number | null;
  paidDaysLeft: number | null;
  paidUntil: string | null;
}

/** 共用試用公司的公司編碼（跟後端 lib/pricing.ts 的 DEMO_COMPANY_CODE 一致） */
const DEMO_COMPANY_CODE = "12345678";
/** 試用剩幾天內、付費剩幾天內開始提醒 */
const TRIAL_REMIND_DAYS = 3;
const PAID_REMIND_DAYS = 7;

/**
 * 頂端提醒：
 * - 共用試用帳號：提醒資料是大家共用的
 * - 老闆／管理員：試用或付費快到期時提醒續約（預付制不會自動扣款，沒提醒會直接被鎖）
 */
export function SubscriptionBanner() {
  const { user, hasRole } = useAuth();
  const isDemo = user?.companyCode === DEMO_COMPANY_CODE;
  const canPay = hasRole("owner", "admin");
  const { data } = useQuery<BillingStatus>({
    queryKey: ["/erp-api/billing/status", "banner"],
    queryFn: async () => {
      const res = await fetch("/erp-api/billing/status", { credentials: "include" });
      if (!res.ok) throw new Error("billing status unavailable");
      return res.json();
    },
    enabled: !!user && canPay && !isDemo,
    staleTime: 10 * 60_000,
    retry: false,
  });

  if (isDemo) {
    return (
      <div className="shrink-0 bg-amber-100 text-amber-900 text-xs md:text-sm py-1.5 px-3 text-center" data-print-hide data-testid="banner-shared-demo">
        這是大家共用的試用帳號，請不要輸入真實資料。
        <a href={`${import.meta.env.BASE_URL}signup`} className="ml-2 font-semibold underline">開自己的公司，免費 7 天</a>
      </div>
    );
  }

  if (!data || data.tenant.isExempt) return null;
  const paid = data.tenant.status === "active" && data.paidUntil !== null;
  const days = paid ? data.paidDaysLeft : data.tenant.status === "trialing" ? data.trialDaysLeft : null;
  if (days === null || days > (paid ? PAID_REMIND_DAYS : TRIAL_REMIND_DAYS)) return null;

  return (
    <div className="shrink-0 bg-amber-100 text-amber-900 text-xs md:text-sm py-1.5 px-3 text-center" data-print-hide data-testid="banner-subscription-expiring">
      {paid ? "訂閱" : "免費試用"}{days <= 0 ? "今天到期" : `還剩 ${days} 天`}，到期後會無法使用。
      <Link href="/billing" className="ml-2 font-semibold underline">{paid ? "前往續約" : "前往付款開通"}</Link>
    </div>
  );
}
