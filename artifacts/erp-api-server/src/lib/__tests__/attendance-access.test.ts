import { describe, expect, it } from "vitest";
import { attendanceScope, isAttendanceManager } from "../attendance-access";

const actor = (role: string | null, employeeId: number | null = null, machine = false) => ({ role, employeeId, machine });

describe("打卡：每個綁了員工的帳號都能打自己的卡", () => {
  it.each(["employee", "sales", "accountant", "finance_admin", "warehouse", "viewer", "某個自訂角色"])(
    "%s 可以打自己的卡、看自己的出勤",
    (role) => {
      expect(attendanceScope(actor(role, 7), 7)).toEqual({ ok: true, employeeId: 7 });
      expect(attendanceScope(actor(role, 7), undefined)).toEqual({ ok: true, employeeId: 7 });
    },
  );

  it.each(["employee", "sales", "accountant", "finance_admin"])("%s 不能動別人的出勤", (role) => {
    const result = attendanceScope(actor(role, 7), 8);
    expect(result.ok).toBe(false);
  });

  it("沒綁員工的一般帳號會被擋，並說明原因", () => {
    const result = attendanceScope(actor("sales", null), 7);
    expect(result).toEqual({ ok: false, error: "這個帳號還沒綁定員工，不能打卡，請聯絡管理員" });
  });

  it("沒指定員工時，一般帳號只會拿到自己，不會拿到全公司", () => {
    expect(attendanceScope(actor("accountant", 3), undefined)).toEqual({ ok: true, employeeId: 3 });
  });
});

describe("人資與管理角色可以看全部", () => {
  it.each(["super_admin", "owner", "admin", "hr_admin"])("%s 是出勤管理者", (role) => {
    expect(isAttendanceManager(actor(role))).toBe(true);
    expect(attendanceScope(actor(role, 1), 9)).toEqual({ ok: true, employeeId: 9 });
    expect(attendanceScope(actor(role, null), undefined)).toEqual({ ok: true, employeeId: undefined });
  });

  it("共用打卡機的機器金鑰視為管理者", () => {
    expect(isAttendanceManager(actor(null, null, true))).toBe(true);
  });

  it("一般角色不是出勤管理者", () => {
    expect(isAttendanceManager(actor("sales", 5))).toBe(false);
    expect(isAttendanceManager(actor(null))).toBe(false);
  });
});
