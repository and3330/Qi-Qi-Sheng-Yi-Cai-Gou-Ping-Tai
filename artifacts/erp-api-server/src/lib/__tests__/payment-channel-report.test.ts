import { describe, expect, it } from "vitest";
import {
  detectReportColumns, findReportHeader, parsePayoutReport, parseReportDate, reconcileReport, reportColumnProblem, reportGridFromText, reportPayoutDates,
} from "../payment-channel-report";
import { agingBucketOf, agingDays, summarizeAging, type OpenReceivable } from "../payment-channel-rules";

/**
 * 注意：以下報表內容全部是「自己編的示意資料」（synthetic），不是綠界或藍新後台真正的匯出檔。
 * 欄位名稱只是用來測「依候選標題找欄位」的邏輯，不代表真實報表長這樣。
 */
const SYNTHETIC_A = [
  "示意報表（自編）,,,,,",
  "查詢區間,2026/12/01~2026/12/05,,,,",
  "交易日期,特店訂單編號,綠界交易編號,交易金額,交易手續費,撥款金額,撥款日期",
  '2026/12/01,AI-1001,2612010001,"3,000",84,"2,916",2026/12/05',
  "2026/12/01,AI-1002,2612010002,1200,34,1166,2026/12/05",
  "2026/12/02,AI-1003,2612020001,5000,140,4860,2026/12/08",
  "合計,,,9200,258,8942,",
].join("\n");

const SYNTHETIC_B = [
  "MerchantOrderNo\tAmt\tFee\tNet Amount\tFund Date",
  "ai1001\t3000\t-84\t2916\t115/12/05",
  "ai1002\t1200\t-34\t1166\t115/12/05",
].join("\n");

const open: OpenReceivable[] = [
  { id: 1, externalRef: "AI-1001", orderNumber: "SO-0001", amount: 3000, projectId: 7, departmentId: null, expectedFee: 84, entryDate: "2026-12-01" },
  { id: 2, externalRef: "AI-1002", orderNumber: "SO-0002", amount: 1200, projectId: 7, departmentId: null, expectedFee: 30, entryDate: "2026-12-01" },
  { id: 3, externalRef: "AI-0999", orderNumber: "SO-0000", amount: 800, projectId: 7, departmentId: null, expectedFee: null, entryDate: "2026-11-30" },
  { id: 4, externalRef: "AI-1010", orderNumber: "SO-0010", amount: 900, projectId: 7, departmentId: null, expectedFee: null, entryDate: "2026-12-04" },
];

describe("撥款報表：找欄位（自編示意資料）", () => {
  it("標題前面有說明列也找得到，欄位照候選名稱對上", () => {
    const parsed = parsePayoutReport(reportGridFromText(SYNTHETIC_A));
    expect(parsed.headerRow).toBe(2);
    expect(parsed.columns).toEqual({ ref: 1, amount: 3, fee: 4, net: 5, payoutDate: 6 });
    expect(parsed.columnsMissing).toEqual([]);
    expect(parsed.rows.map(r => [r.line, r.ref, r.amount, r.fee, r.net, r.payoutDate])).toEqual([
      [4, "AI-1001", 3000, 84, 2916, "2026-12-05"],
      [5, "AI-1002", 1200, 34, 1166, "2026-12-05"],
      [6, "AI-1003", 5000, 140, 4860, "2026-12-08"],
    ]);
    expect(parsed.summaryRows).toBe(1);
    expect(parsed.skipped).toEqual([]);
  });

  it("英文標題、Tab 分隔、民國年日期；手續費寫負數但跟撥款金額對得起來時當成扣款並提醒", () => {
    const parsed = parsePayoutReport(reportGridFromText(SYNTHETIC_B));
    expect(parsed.columns).toEqual({ ref: 0, amount: 1, fee: 2, net: 3, payoutDate: 4 });
    expect(parsed.rows.map(r => [r.ref, r.amount, r.fee, r.net, r.payoutDate])).toEqual([["ai1001", 3000, 84, 2916, "2026-12-05"], ["ai1002", 1200, 34, 1166, "2026-12-05"]]);
    expect(parsed.warnings.join()).toContain("寫成負數");
  });

  it("「手續費率」不會被當成手續費；籠統的「金額」排在最後才用", () => {
    expect(detectReportColumns(["訂單編號", "手續費率", "手續費", "撥款金額", "金額"])).toEqual({ ref: 0, amount: 4, fee: 2, net: 3, payoutDate: null });
    // 很短的英文只接受完全一樣
    expect(detectReportColumns(["Order No", "feetype", "internet"])).toEqual({ ref: 0, amount: null, fee: null, net: null, payoutDate: null });
  });

  it("找不到訂單編號欄：回報缺什麼、讀到哪些標題；使用者指定欄位後就能讀", () => {
    const grid = reportGridFromText("單號,實付,扣款\nAI-1001,3000,84\n");
    const parsed = parsePayoutReport(grid);
    expect(parsed.columnsMissing).toEqual(["ref", "amount"]);
    expect(parsed.rows).toEqual([]);
    const message = reportColumnProblem(parsed) || "";
    expect(message).toContain("訂單編號");
    expect(message).toContain("單號、實付、扣款");
    const mapped = parsePayoutReport(grid, { headerRow: 0, columns: { ref: 0, amount: 1, fee: 2 } });
    expect(mapped.columnsMissing).toEqual([]);
    expect(mapped.rows.map(r => [r.ref, r.amount, r.fee, r.net])).toEqual([["AI-1001", 3000, 84, null]]);
    expect(reportColumnProblem(mapped)).toBeNull();
  });

  it("完全認不得的檔案：把第一個像表格的列當標題交給使用者指定", () => {
    expect(findReportHeader([["說明"], ["甲", "乙", "丙"], ["1", "2", "3"]]).headerRow).toBe(1);
    expect(reportColumnProblem(parsePayoutReport([["只有一格"]]))).toContain("找不到像表格的內容");
  });

  it("不默默丟資料也不修數字：看不懂的金額、沒有編號卻有金額的列、報表自己對不起來的列都列出來", () => {
    const parsed = parsePayoutReport(reportGridFromText([
      "商店訂單編號,訂單金額,手續費,實收金額",
      "AI-1,1000,28,972",
      "AI-2,abc,28,972",
      ",0,30,-30",
      "AI-3,1000,28,970",
      "AI-4,,28,972",
      "1.23E+15,1000,28,972",
    ].join("\n")));
    expect(parsed.rows.map(r => r.ref)).toEqual(["AI-1", "AI-3"]);
    expect(parsed.rows[1].notes[0]).toContain("報表自己對不起來");
    expect(parsed.rows[1].fee).toBe(28); // 不會自己把手續費改成 30
    expect(parsed.skipped.map(s => s.line)).toEqual([3, 4, 6, 7]);
    expect(parsed.skipped[1].reason).toContain("沒有訂單編號但有金額");
  });

  it("沒有手續費欄時用「交易金額 − 撥款金額」並寫在提醒裡；兩欄都沒有就提醒手續費當 0", () => {
    const fromNet = parsePayoutReport(reportGridFromText("訂單編號,交易金額,撥款金額\nAI-1,1000,972\n"));
    expect(fromNet.rows[0].fee).toBe(28);
    expect(fromNet.warnings.join()).toContain("交易金額 − 撥款金額");
    const noFee = parsePayoutReport(reportGridFromText("訂單編號,交易金額\nAI-1,1000\n"));
    expect(noFee.rows[0].fee).toBe(0);
    expect(noFee.warnings.join()).toContain("當成 0");
  });

  it("日期：西元、民國、Excel 序號", () => {
    expect(parseReportDate("2026/12/05 10:30")).toBe("2026-12-05");
    expect(parseReportDate("115/12/05")).toBe("2026-12-05");
    expect(parseReportDate("46361")).toBe("2026-12-05");
    expect(parseReportDate("—")).toBeNull();
  });

  it("一份報表有好幾個撥款日期時分組", () => {
    const parsed = parsePayoutReport(reportGridFromText(SYNTHETIC_A));
    expect(reportPayoutDates(parsed.rows)).toEqual([{ date: "2026-12-05", count: 2, net: 4082 }, { date: "2026-12-08", count: 1, net: 4860 }]);
  });
});

describe("撥款報表：對到欠款（自編示意資料）", () => {
  const rows = parsePayoutReport(reportGridFromText(SYNTHETIC_A)).rows;

  it("對上的、對不上的、帳上有但報表沒有的分開列，差額照實算出來", () => {
    const recon = reconcileReport(open, rows);
    expect(recon.matched.map(m => [m.line, m.receivableId, m.amount, m.fee, m.feeDiff])).toEqual([[4, 1, 3000, 84, 0], [5, 2, 1200, 34, 4]]);
    expect(recon.unmatched.map(u => [u.line, u.ref])).toEqual([[6, "AI-1003"]]);
    expect(recon.unmatched[0].reason).toContain("找不到");
    // 帳上比這批最後一筆（12/01）還早或同一天、卻沒在報表裡的
    expect(recon.notInReport.map(r => r.ref)).toEqual(["AI-0999"]);
    expect([recon.notInReportCount, recon.notInReportAmount, recon.laterCount, recon.laterAmount]).toEqual([1, 800, 1, 900]);
    expect(recon.totals).toMatchObject({
      reportRows: 3, reportAmount: 9200, reportFee: 258, reportNet: 8942, reportNetFromColumn: true,
      matchedCount: 2, matchedGross: 4200, matchedFee: 118, matchedNet: 4082, netDifference: 4860, feeDiffCount: 1, feeDiffTotal: 4,
    });
    // 交給原本撥款沖銷的明細跟報表列一一對應，對不上的那一筆也在裡面（入帳時會被原本的檢查擋下）
    expect(recon.lines).toEqual([{ ref: "AI-1001", amount: 3000, fee: 84 }, { ref: "AI-1002", amount: 1200, fee: 34 }, { ref: "AI-1003", amount: 5000, fee: 140 }]);
    expect(recon.plan.problems.map(p => p.line)).toEqual([3]);
  });

  it("只挑一個撥款日期時全部對上，差額是 0", () => {
    const recon = reconcileReport(open, rows.filter(r => r.payoutDate === "2026-12-05"));
    expect(recon.unmatched).toEqual([]);
    expect(recon.totals.netDifference).toBe(0);
    expect(recon.plan.net).toBe(4082);
  });

  it("報表金額跟帳上不一樣時不會硬對", () => {
    const recon = reconcileReport(open, [{ line: 2, ref: "AI-1001", amount: 2999, fee: 84, net: 2915, payoutDate: null, notes: [] }]);
    expect(recon.matched).toEqual([]);
    expect(recon.unmatched[0].reason).toContain("金額對不上");
  });
});

describe("通路欠款帳齡", () => {
  it("天數與分格的邊界", () => {
    expect(agingDays("2026-12-06", "2026-12-06")).toBe(0);
    expect(agingDays("2026-11-29", "2026-12-06")).toBe(7);
    expect(agingDays("2026-12-10", "2026-12-06")).toBe(0);
    expect([0, 7, 8, 14, 15, 30, 31, 400].map(agingBucketOf)).toEqual(["d0_7", "d0_7", "d8_14", "d8_14", "d15_30", "d15_30", "d31plus", "d31plus"]);
  });

  it("依通路分四格加總，退款（負數）照樣算進去", () => {
    const result = summarizeAging([
      { channelId: 2, entryDate: "2026-12-05", amount: 1000, count: 2 },
      { channelId: 2, entryDate: "2026-11-25", amount: 500 },
      { channelId: 2, entryDate: "2026-10-01", amount: -200 },
      { channelId: 1, entryDate: "2026-11-10", amount: 300 },
    ], "2026-12-06");
    expect(result.map(r => r.channelId)).toEqual([1, 2]);
    expect(result[1]).toEqual({
      channelId: 2, amount: 1300, count: 4, oldestDays: 66,
      buckets: { d0_7: { amount: 1000, count: 2 }, d8_14: { amount: 500, count: 1 }, d15_30: { amount: 0, count: 0 }, d31plus: { amount: -200, count: 1 } },
    });
    expect(result[0].buckets.d15_30).toEqual({ amount: 300, count: 1 });
  });
});
