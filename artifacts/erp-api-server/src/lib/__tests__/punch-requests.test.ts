import { describe, expect, it } from "vitest";
import { canReviewPunchRequest, mergedPunchTimes, punchRequestText, readPunchRequest } from "../punch-requests";

const read = (body: Record<string, unknown>) => readPunchRequest(body, "2026-12-09", "2026-10-08");

describe("補卡申請內容", () => {
  it("只補下班也可以", () => {
    expect(read({ date: "2026-12-08", checkOut: "18:05", reason: " 忘記打下班卡 " })).toEqual({ date: "2026-12-08", checkIn: null, checkOut: "18:05", reason: "忘記打下班卡" });
  });
  it.each([
    [{ date: "2026-12-10", checkIn: "09:00", reason: "x" }, "未來"],
    [{ date: "2026-10-01", checkIn: "09:00", reason: "x" }, "人資"],
    [{ date: "2026-12-08", reason: "x" }, "至少"],
    [{ date: "2026-12-08", checkIn: "9點", reason: "x" }, "上班時間"],
    [{ date: "2026-12-08", checkIn: "09:00", reason: "  " }, "原因"],
    [{ checkIn: "09:00", reason: "x" }, "日期"],
  ])("不合理的會擋 %#", (body, message) => {
    const result = read(body);
    expect("error" in result && result.error).toContain(message);
  });
});

describe("核准時要寫進去的時間", () => {
  it("沒填的沿用原本紀錄", () => {
    expect(mergedPunchTimes({ checkIn: null, checkOut: "18:05" }, { checkIn: "08:58", checkOut: null })).toEqual({ checkIn: "08:58", checkOut: "18:05" });
  });
  it("申請有填就蓋掉原本的", () => {
    expect(mergedPunchTimes({ checkIn: "09:00", checkOut: null }, { checkIn: "10:30", checkOut: "18:00" })).toEqual({ checkIn: "09:00", checkOut: "18:00" });
  });
  it("整天沒紀錄又沒填上班時間，不能補", () => {
    expect(mergedPunchTimes({ checkIn: null, checkOut: "18:00" }, null)).toHaveProperty("error");
  });
  it("下班不能早於上班", () => {
    expect(mergedPunchTimes({ checkIn: "19:00", checkOut: null }, { checkIn: "09:00", checkOut: "18:00" })).toHaveProperty("error");
  });
});

describe("誰可以審", () => {
  it("主管、人資可以審別人的，不能審自己的", () => {
    expect(canReviewPunchRequest({ role: "manager", employeeId: 5 }, 6)).toBe(true);
    expect(canReviewPunchRequest({ role: "hr_admin", employeeId: 5 }, 5)).toBe(false);
  });
  it("老闆可以審自己的；一般員工不能審", () => {
    expect(canReviewPunchRequest({ role: "owner", employeeId: 5 }, 5)).toBe(true);
    expect(canReviewPunchRequest({ role: "employee", employeeId: 5 }, 6)).toBe(false);
  });
});

it("申請摘要", () => {
  expect(punchRequestText({ date: "2026-12-08", checkIn: null, checkOut: "18:05" })).toBe("2026-12-08 下班 18:05");
});
