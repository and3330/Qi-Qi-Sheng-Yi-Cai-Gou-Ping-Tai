import { describe, it, expect } from "vitest";
import { buildCheckout, checkMacValue, ecpayPayConfig, macMatches, newTradeNo, nextPaidUntil, tradeDate } from "../ecpay-pay";

// 綠界官方文件「檢查碼機制說明」的範例（測試特店 3002607）
const KEY = "pwFHCqoQZGmho4w6";
const IV = "EkRm7iFT261dpevs";
const OFFICIAL = {
  TradeDesc: "促銷方案",
  PaymentType: "aio",
  MerchantTradeDate: "2023/03/12 15:30:23",
  MerchantTradeNo: "ecpay20230312153023",
  MerchantID: "3002607",
  ReturnURL: "https://www.ecpay.com.tw/receive.php",
  ItemName: "Apple iphone 15",
  TotalAmount: "30000",
  ChoosePayment: "ALL",
  EncryptType: "1",
};

describe("綠界檢查碼", () => {
  it("算出來跟官方範例一樣", () => {
    expect(checkMacValue(OFFICIAL, KEY, IV)).toBe("6C51C9E6888DE861FD62FB1DD17029FC742634498FD813DC43D4243B5685B840");
  });

  it("通知內容被改過就驗不過", () => {
    const mac = checkMacValue(OFFICIAL, KEY, IV);
    expect(macMatches({ ...OFFICIAL, CheckMacValue: mac }, KEY, IV)).toBe(true);
    expect(macMatches({ ...OFFICIAL, TotalAmount: "1", CheckMacValue: mac }, KEY, IV)).toBe(false);
    expect(macMatches({ ...OFFICIAL }, KEY, IV)).toBe(false);
  });
});

describe("綠界付款表單", () => {
  it("沒設定齊全就當作尚未開放；預設走測試環境", () => {
    expect(ecpayPayConfig({})).toBeNull();
    const stage = ecpayPayConfig({ ECPAY_PAY_MERCHANT_ID: "3002607", ECPAY_PAY_HASH_KEY: KEY, ECPAY_PAY_HASH_IV: IV });
    expect(stage?.isStage).toBe(true);
    expect(stage?.checkoutUrl).toContain("payment-stage.ecpay.com.tw");
    const prod = ecpayPayConfig({ ECPAY_PAY_MERCHANT_ID: "1", ECPAY_PAY_HASH_KEY: "k", ECPAY_PAY_HASH_IV: "v", ECPAY_PAY_ENV: "production" });
    expect(prod?.checkoutUrl).toBe("https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5");
  });

  it("表單欄位齊全，檢查碼驗得過", () => {
    const config = ecpayPayConfig({ ECPAY_PAY_MERCHANT_ID: "3002607", ECPAY_PAY_HASH_KEY: KEY, ECPAY_PAY_HASH_IV: IV })!;
    const { fields } = buildCheckout(config, {
      tradeNo: "ERPTEST0001", amount: 900, itemName: "神幫手 AI ERP 月繳方案",
      notifyUrl: "https://example.com/api/public/billing/ecpay-notify", backUrl: "https://example.com/app/billing",
      now: new Date("2026-12-06T04:05:06Z"),
    });
    expect(fields).toMatchObject({ TotalAmount: "900", ChoosePayment: "Credit", PaymentType: "aio", EncryptType: "1", MerchantTradeDate: "2026/12/06 12:05:06" });
    expect(macMatches(fields, KEY, IV)).toBe(true);
  });

  it("訂單編號是 20 碼以內的英數字；時間是台灣時間", () => {
    expect(newTradeNo()).toMatch(/^[A-Z0-9]{8,20}$/);
    expect(newTradeNo(1, 0.5)).not.toBe(newTradeNo(2, 0.5));
    expect(tradeDate(new Date("2026-12-31T18:00:00Z"))).toBe("2027/01/01 02:00:00");
  });
});

describe("付款後可以用到哪一天", () => {
  const now = new Date("2026-12-06T00:00:00Z");

  it("第一次月繳：一個月再加送 14 天", () => {
    const until = nextPaidUntil({ now, paidUntil: null, trialEndsAt: null, plan: "monthly", firstPayment: true });
    expect(until.toISOString()).toBe("2027-01-20T00:00:00.000Z");
  });

  it("第一次年繳：一年再加送 14 天", () => {
    const until = nextPaidUntil({ now, paidUntil: null, trialEndsAt: null, plan: "yearly", firstPayment: true });
    expect(until.toISOString()).toBe("2027-12-20T00:00:00.000Z");
  });

  it("試用還沒用完就付費，剩下的試用天數不會不見", () => {
    const until = nextPaidUntil({ now, paidUntil: null, trialEndsAt: new Date("2026-12-10T00:00:00Z"), plan: "monthly", firstPayment: true });
    expect(until.toISOString()).toBe("2027-01-24T00:00:00.000Z");
  });

  it("續約從原本的到期日往後加，不再送 14 天", () => {
    const until = nextPaidUntil({ now, paidUntil: new Date("2026-12-20T00:00:00Z"), trialEndsAt: null, plan: "monthly", firstPayment: false });
    expect(until.toISOString()).toBe("2027-01-20T00:00:00.000Z");
  });

  it("過期一陣子才續約，從今天算", () => {
    const until = nextPaidUntil({ now, paidUntil: new Date("2026-10-01T00:00:00Z"), trialEndsAt: null, plan: "monthly", firstPayment: false });
    expect(until.toISOString()).toBe("2027-01-06T00:00:00.000Z");
  });

  it("月底加一個月不會跳到下下個月", () => {
    const until = nextPaidUntil({ now: new Date("2027-01-31T00:00:00Z"), paidUntil: null, trialEndsAt: null, plan: "monthly", firstPayment: false });
    expect(until.toISOString()).toBe("2027-02-28T00:00:00.000Z");
  });
});
