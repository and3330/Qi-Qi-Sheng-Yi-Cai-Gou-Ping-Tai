import { createHash, timingSafeEqual } from "node:crypto";
import { PLANS, PAID_BONUS_DAYS, type PlanKey } from "./pricing";

/**
 * 綠界全方位金流（收訂閱費與 AI 點數）。
 * 這是平台自己的收款帳號，跟各公司開電子發票用的綠界設定無關。
 * 這個檔案不碰資料庫，方便單獨測試。
 */
const STAGE_URL = "https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5";
const PRODUCTION_URL = "https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5";

export interface EcpayPayConfig {
  merchantId: string;
  hashKey: string;
  hashIV: string;
  isStage: boolean;
  checkoutUrl: string;
}

/** 讀環境變數；沒設定齊全就回 null（訂閱頁會顯示尚未開放線上付款） */
export function ecpayPayConfig(env: NodeJS.ProcessEnv = process.env): EcpayPayConfig | null {
  const merchantId = env.ECPAY_PAY_MERCHANT_ID;
  const hashKey = env.ECPAY_PAY_HASH_KEY;
  const hashIV = env.ECPAY_PAY_HASH_IV;
  if (!merchantId || !hashKey || !hashIV) return null;
  const isStage = String(env.ECPAY_PAY_ENV || "").toLowerCase() !== "production";
  return { merchantId, hashKey, hashIV, isStage, checkoutUrl: isStage ? STAGE_URL : PRODUCTION_URL };
}

/** 綠界要求的 URL 編碼（對齊 .NET 的結果） */
function dotNetUrlEncode(text: string): string {
  return encodeURIComponent(text)
    .replace(/%20/g, "+")
    .replace(/~/g, "%7e")
    .replace(/'/g, "%27");
}

/** 檢查碼：參數依名稱排序 → 前後加 HashKey / HashIV → URL 編碼 → 轉小寫 → SHA256 → 轉大寫 */
export function checkMacValue(params: Record<string, string | number>, hashKey: string, hashIV: string): string {
  const sorted = Object.keys(params)
    .filter((key) => key !== "CheckMacValue")
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase(), "en"))
    .map((key) => `${key}=${params[key]}`)
    .join("&");
  const raw = `HashKey=${hashKey}&${sorted}&HashIV=${hashIV}`;
  return createHash("sha256").update(dotNetUrlEncode(raw).toLowerCase()).digest("hex").toUpperCase();
}

export function macMatches(params: Record<string, string>, hashKey: string, hashIV: string): boolean {
  const given = Buffer.from(String(params.CheckMacValue || "").toUpperCase());
  const expected = Buffer.from(checkMacValue(params, hashKey, hashIV));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** 訂單編號：最多 20 碼英數字，不可重複 */
export function newTradeNo(now = Date.now(), random = Math.random()): string {
  const tail = Math.floor(random * 36 ** 4).toString(36).padStart(4, "0");
  return `ERP${now.toString(36)}${tail}`.toUpperCase().slice(0, 20);
}

/** 綠界要的時間格式（台灣時間）：yyyy/MM/dd HH:mm:ss */
export function tradeDate(now = new Date()): string {
  const tw = new Date(now.getTime() + 8 * 3_600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${tw.getUTCFullYear()}/${p(tw.getUTCMonth() + 1)}/${p(tw.getUTCDate())} ${p(tw.getUTCHours())}:${p(tw.getUTCMinutes())}:${p(tw.getUTCSeconds())}`;
}

export interface CheckoutInput {
  tradeNo: string;
  amount: number;
  itemName: string;
  /** 綠界伺服器通知付款結果的網址 */
  notifyUrl: string;
  /** 付完款「返回商店」的網址 */
  backUrl: string;
  now?: Date;
}

/** 產生要送到綠界付款頁的表單欄位（由瀏覽器以表單 POST 送出） */
export function buildCheckout(config: EcpayPayConfig, input: CheckoutInput): { action: string; fields: Record<string, string> } {
  const fields: Record<string, string> = {
    MerchantID: config.merchantId,
    MerchantTradeNo: input.tradeNo,
    MerchantTradeDate: tradeDate(input.now),
    PaymentType: "aio",
    TotalAmount: String(input.amount),
    TradeDesc: "ERP subscription",
    ItemName: input.itemName,
    ReturnURL: input.notifyUrl,
    ClientBackURL: input.backUrl,
    ChoosePayment: "Credit",
    EncryptType: "1",
  };
  fields.CheckMacValue = checkMacValue(fields, config.hashKey, config.hashIV);
  return { action: config.checkoutUrl, fields };
}

function addPeriod(from: Date, plan: PlanKey): Date {
  const next = new Date(from);
  if (PLANS[plan].interval === "year") next.setUTCFullYear(next.getUTCFullYear() + 1);
  else next.setUTCMonth(next.getUTCMonth() + 1);
  // 1/31 加一個月會跑到 3 月初：退回該月最後一天
  if (next.getUTCDate() !== from.getUTCDate()) next.setUTCDate(0);
  return next;
}

/**
 * 付款後可以用到哪一天。
 * 從「現在、原本的到期日、還沒用完的試用到期日」三者最晚的那天往後加一期；
 * 第一次付費再多送 14 天。
 */
export function nextPaidUntil(input: {
  now: Date;
  paidUntil: Date | null;
  trialEndsAt: Date | null;
  plan: PlanKey;
  firstPayment: boolean;
}): Date {
  const base = new Date(Math.max(
    input.now.getTime(),
    input.paidUntil?.getTime() ?? 0,
    input.trialEndsAt?.getTime() ?? 0,
  ));
  const next = addPeriod(base, input.plan);
  if (input.firstPayment) next.setUTCDate(next.getUTCDate() + PAID_BONUS_DAYS);
  return next;
}
