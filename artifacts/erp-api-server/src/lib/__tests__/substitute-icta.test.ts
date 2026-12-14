import { describe, it, expect } from "vitest";
import { ictaTeacherNo, substituteToIcta, substituteIctaResult } from "../substitute-icta";

const order = { orderNumber: "SO-1", caseTime: "13:30-15:00", extraFields: { ictaCase: { id: 9 } } };
const a = { name: "王老師", teacherId: "ICTA-3" }, b = { name: "林老師", teacherId: "ICTA-5" };
const record = { id: 12, classDate: "2026-12-10", note: " 帶教具 " };

describe("代課登記同步到 ICTA PRO", () => {
  it("老師編號只有 ICTA-數字 才對得到平台講師", () => {
    expect(ictaTeacherNo("ICTA-12")).toBe(12);
    expect(ictaTeacherNo("T0100")).toBeNull();
    expect(ictaTeacherNo(null)).toBeNull();
  });

  it("整理成送出的內容，帶銷貨單的上課時間", () => {
    expect(substituteToIcta(record, order, a, b)).toEqual({ ok: true, payload: {
      externalRef: "12", orderRef: "SO-1", originalTeacherId: 3, substituteTeacherId: 5, date: "2026-12-10", startTime: "13:30", endTime: "15:00", note: "帶教具",
    } });
  });

  it("銷貨單沒送件、老師不是平台講師就不送，說明原因", () => {
    expect(substituteToIcta(record, { ...order, extraFields: {} }, a, b)).toMatchObject({ ok: false, reason: expect.stringContaining("還沒送件") });
    expect(substituteToIcta(record, order, a, { name: "陳老師", teacherId: "T0100" })).toMatchObject({ ok: false, reason: expect.stringContaining("陳老師") });
    expect(substituteToIcta(record, order, { name: "趙老師", teacherId: "T0001" }, b)).toMatchObject({ ok: false, reason: expect.stringContaining("趙老師") });
  });

  it("對方的回覆整理成看得懂的結果", () => {
    expect(substituteIctaResult({ created: true, substitute: { id: 7 }, notified: { line: true, inApp: true } }, "t")).toEqual({ status: "sent", message: "已用 LINE 通知代課老師並排進行事曆", at: "t", remoteId: 7, line: true, inApp: true });
    expect(substituteIctaResult({ created: true, substitute: { id: 7 }, notified: { line: false, inApp: true } }).message).toContain("沒有綁 LINE");
    expect(substituteIctaResult({ created: false, substitute: { id: 7 } }).message).toContain("沒有重複通知");
    expect(substituteIctaResult({}).status).toBe("failed");
  });
});
