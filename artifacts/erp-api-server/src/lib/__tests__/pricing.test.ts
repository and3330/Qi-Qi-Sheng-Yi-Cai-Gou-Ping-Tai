import { describe, it, expect } from "vitest";
import { PLANS, PAID_BONUS_DAYS, TRIAL_DAYS, planOf, publicPricing } from "../pricing";
import { isBlockedForDemo } from "../demo-rules";

describe("收費方式", () => {
  it("月繳 900、年繳 10,000，試用 7 天，付費加送 14 天", () => {
    expect(PLANS.monthly.amountTwd).toBe(900);
    expect(PLANS.yearly.amountTwd).toBe(10_000);
    expect(TRIAL_DAYS).toBe(7);
    expect(PAID_BONUS_DAYS).toBe(14);
    expect(publicPricing()).toMatchObject({ currency: "TWD", monthlyTwd: 900, yearlyTwd: 10_000, trialDays: 7, paidBonusDays: 14 });
  });

  it("沒指定或亂填方案一律當月繳", () => {
    expect(planOf("yearly")).toBe("yearly");
    expect(planOf("monthly")).toBe("monthly");
    expect(planOf(undefined)).toBe("monthly");
    expect(planOf("free")).toBe("monthly");
  });
});

describe("共用試用帳號的限制", () => {
  it("看資料不擋", () => {
    expect(isBlockedForDemo("GET", "/admin/users")).toBe(false);
    expect(isBlockedForDemo("GET", "/api-keys")).toBe(false);
  });

  it("改密碼、動帳號、金鑰、寄信、付款、串接都擋", () => {
    expect(isBlockedForDemo("POST", "/admin/me/change-password")).toBe(true);
    expect(isBlockedForDemo("POST", "/admin/users")).toBe(true);
    expect(isBlockedForDemo("DELETE", "/admin/users/3")).toBe(true);
    expect(isBlockedForDemo("POST", "/api-keys")).toBe(true);
    expect(isBlockedForDemo("POST", "/email/send")).toBe(true);
    expect(isBlockedForDemo("POST", "/billing/subscribe")).toBe(true);
    expect(isBlockedForDemo("PUT", "/tenant-integrations/ecpay")).toBe(true);
  });

  it("一般單據照常能新增，登入登出也不擋", () => {
    expect(isBlockedForDemo("POST", "/quotations")).toBe(false);
    expect(isBlockedForDemo("POST", "/sales-orders")).toBe(false);
    expect(isBlockedForDemo("POST", "/admin/login")).toBe(false);
    expect(isBlockedForDemo("POST", "/admin/logout")).toBe(false);
    expect(isBlockedForDemo("PUT", "/admin/me/shortcuts")).toBe(false);
  });
});
