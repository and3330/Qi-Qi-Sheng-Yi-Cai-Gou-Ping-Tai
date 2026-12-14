import { describe, expect, it } from "vitest";
import { buildReconRequest, decodeReconBody, fetchEcpayRecon, inspectReconText, reconRangeProblem } from "../ecpay-recon";
import { checkMacValue } from "../ecpay-pay";
import { parsePayoutReport, reportGridFromText, reportPayoutDates } from "../payment-channel-report";

/**
 * 注意：標題列照綠界官方文件（下載特店對帳媒體檔，舊版格式）寫的欄位名稱與順序，
 * 但下面的明細是「自己編的示意資料」，不是真的從綠界抓回來的檔案。
 * 真實檔案的欄位若和文件不同，要拿實際抓回來的內容再對一次。
 */
const HEADER = "交易日期,綠界交易序號,特店訂單編號,ATM條碼,交易金額,付款方式,付款結果,付款日期,款項來源(銀行/超商),通路費,交易服務費率(%數 / $筆),交易服務費金額,應收款項(淨額),撥款狀態,撥款日期,備註";
const SAMPLE = [
  HEADER,
  "2026/12/01 10:00:00,2612011000001234,AIU0001,,1000,信用卡,已付款,2026/12/01 10:01:00,,0,2.75%,28,972,已撥款,2026/12/04,",
  "2026/12/01 11:00:00,2612011100005678,AIU0002,,2000,信用卡,已付款,2026/12/01 11:02:00,,0,2.75%,55,1945,已撥款,2026/12/04,",
].join("\r\n");

const config = { merchantId: "2000132", hashKey: "5294y06JbISpM5x9", hashIV: "v77hoKGq4kWxNNIS", isStage: true };

describe("綠界對帳檔：請求", () => {
  it("依撥款日期、舊版格式、UTF-8，並帶正確的檢查碼", () => {
    const { url, fields } = buildReconRequest(config, "2026-12-01", "2026-12-07");
    expect(url).toBe("https://vendor-stage.ecpay.com.tw/PaymentMedia/TradeNoAio");
    expect(fields).toMatchObject({ MerchantID: "2000132", DateType: "4", BeginDate: "2026-12-01", EndDate: "2026-12-07", MediaFormated: "0", CharSet: "2" });
    const { CheckMacValue, ...rest } = fields;
    expect(CheckMacValue).toBe(checkMacValue(rest, config.hashKey, config.hashIV));
    expect(CheckMacValue).toMatch(/^[0-9A-F]{64}$/);
  });
  it("正式環境用正式網址", () => {
    expect(buildReconRequest({ ...config, isStage: false }, "2026-12-01", "2026-12-01").url).toBe("https://vendor.ecpay.com.tw/PaymentMedia/TradeNoAio");
  });
  it("日期範圍檢查", () => {
    expect(reconRangeProblem("2026-12-01", "2026-12-07")).toBeNull();
    expect(reconRangeProblem("2026-12-01", "2026-12-31")).toBeNull();
    expect(reconRangeProblem("2026-12-01", "2027-01-01")).toMatch(/最多/);
    expect(reconRangeProblem("2026-12-07", "2026-12-01")).toMatch(/不能晚於/);
    expect(reconRangeProblem("2026/12/01", "2026-12-07")).toMatch(/請填/);
    expect(reconRangeProblem("", "")).toMatch(/請填/);
  });
});

describe("綠界對帳檔：回應", () => {
  it("正常的檔案：算出明細筆數", () => {
    expect(inspectReconText(SAMPLE).dataRows).toBe(2);
  });
  it("只有標題列：這段期間沒有撥款", () => {
    expect(inspectReconText(`${HEADER}\r\n`).dataRows).toBe(0);
  });
  it("標題列加一列只有備註的訊息：當成綠界的錯誤原樣回報", () => {
    expect(() => inspectReconText(`${HEADER}\r\n,,,,,,,,,,,,,,,CheckMacValue Error`)).toThrow(/綠界回報：CheckMacValue Error/);
  });
  it("只有一筆真的明細時不會被誤判成錯誤", () => {
    expect(inspectReconText(SAMPLE.split("\r\n").slice(0, 2).join("\r\n")).dataRows).toBe(1);
  });
  it("回的不是對帳檔（網頁或錯誤字串）：說明常見原因，並帶綠界回的文字", () => {
    expect(() => inspectReconText("<html><body>IP not allowed</body></html>")).toThrow(/IP not allowed/);
    expect(() => inspectReconText("0|Error")).toThrow(/沒有回對帳檔/);
    expect(() => inspectReconText("")).toThrow(/沒有回任何內容/);
  });
  it("Big5 的內容也讀得出來", () => {
    // 「撥款」的 Big5 位元組
    expect(decodeReconBody(new Uint8Array([0xbc, 0xb7, 0xb4, 0xda]))).toBe("撥款");
    expect(decodeReconBody(new TextEncoder().encode("﻿撥款"))).toBe("撥款");
  });
});

describe("綠界對帳檔：抓檔", () => {
  it("用 POST 表單送出，成功時回文字與筆數", async () => {
    let seen: { url: string; body: string } | null = null;
    const fake = (async (url: any, init: any) => {
      seen = { url: String(url), body: String(init.body) };
      return new Response(new TextEncoder().encode(SAMPLE), { status: 200 });
    }) as typeof fetch;
    const file = await fetchEcpayRecon(config, "2026-12-01", "2026-12-07", fake);
    expect(file.dataRows).toBe(2);
    expect(seen!.url).toContain("vendor-stage.ecpay.com.tw");
    expect(seen!.body).toContain("DateType=4");
    expect(seen!.body).not.toContain(config.hashKey);
    expect(seen!.body).not.toContain(config.hashIV);
  });
  it("綠界回錯誤狀態碼：說明被拒絕", async () => {
    const fake = (async () => new Response("Forbidden", { status: 403 })) as typeof fetch;
    await expect(fetchEcpayRecon(config, "2026-12-01", "2026-12-07", fake)).rejects.toThrow(/HTTP 403/);
  });
  it("連不上：回看得懂的訊息", async () => {
    const fake = (async () => { throw new Error("ECONNRESET"); }) as typeof fetch;
    await expect(fetchEcpayRecon(config, "2026-12-01", "2026-12-07", fake)).rejects.toThrow(/連不上綠界/);
  });
  it("日期不對就不會送出", async () => {
    let called = false;
    const fake = (async () => { called = true; return new Response(""); }) as typeof fetch;
    await expect(fetchEcpayRecon(config, "2026-12-07", "2026-12-01", fake)).rejects.toThrow(/不能晚於/);
    expect(called).toBe(false);
  });
});

describe("綠界對帳檔：接到原本的撥款報表比對", () => {
  it("認得訂單編號、交易金額、撥款金額、撥款日期；手續費用「交易金額 − 應收款項」算", () => {
    const parsed = parsePayoutReport(reportGridFromText(SAMPLE));
    expect(parsed.columnsMissing).toEqual([]);
    expect(parsed.headers[parsed.columns.ref as number]).toBe("特店訂單編號");
    expect(parsed.headers[parsed.columns.amount as number]).toBe("交易金額");
    expect(parsed.headers[parsed.columns.net as number]).toBe("應收款項(淨額)");
    expect(parsed.headers[parsed.columns.payoutDate as number]).toBe("撥款日期");
    expect(parsed.columns.fee).toBeNull();
    expect(parsed.rows.map(r => [r.ref, r.amount, r.fee, r.net, r.payoutDate])).toEqual([
      ["AIU0001", 1000, 28, 972, "2026-12-04"],
      ["AIU0002", 2000, 55, 1945, "2026-12-04"],
    ]);
    expect(reportPayoutDates(parsed.rows)).toEqual([{ date: "2026-12-04", count: 2, net: 2917 }]);
  });
});
