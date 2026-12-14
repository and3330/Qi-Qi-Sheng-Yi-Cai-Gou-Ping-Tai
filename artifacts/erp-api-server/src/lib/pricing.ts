/** 收費方式（老闆 2026-12-06 定）：月繳 900、年繳 10,000（新台幣），註冊試用 7 天，付費再多送 14 天。 */
export const PLANS = {
  monthly: { key: "monthly", label: "月繳", amountTwd: 900, interval: "month" },
  yearly: { key: "yearly", label: "年繳", amountTwd: 10_000, interval: "year" },
} as const;
export type PlanKey = keyof typeof PLANS;

export const TRIAL_DAYS = 7;
/** 第一次付費時多送的使用天數 */
export const PAID_BONUS_DAYS = 14;

/** 共用試用公司：大家用同一組帳號進來試，不用各自開一個資料庫空間 */
export const DEMO_COMPANY_CODE = "12345678";

export function planOf(value: unknown): PlanKey {
  return value === "yearly" ? "yearly" : "monthly";
}

export function publicPricing() {
  return {
    currency: "TWD",
    monthlyTwd: PLANS.monthly.amountTwd,
    yearlyTwd: PLANS.yearly.amountTwd,
    trialDays: TRIAL_DAYS,
    paidBonusDays: PAID_BONUS_DAYS,
  };
}

/** AI 點數：一包 100 點的售價（新台幣）。原本是 US$10，改用綠界後先訂 300，老闆可再調 */
export const CREDIT_PACK_TWD = 300;
export const CREDITS_PER_PACK = 100;
