/**
 * 出勤資料誰看得到、誰能打卡。
 * 打卡是每個人都要用的（老闆 2026-12-07）：不管是業務、會計、倉管還是員工帳號，
 * 只要帳號有綁員工，就能打自己的卡、看自己的出勤；看別人的才需要人資或管理角色。
 */
export const ATTENDANCE_MANAGER_ROLES = ["super_admin", "owner", "admin", "hr_admin"] as const;

export type AttendanceActor = {
  /** 沒有對應使用者的機器金鑰（共用打卡機） */
  machine: boolean;
  role: string | null | undefined;
  employeeId: number | null | undefined;
};

export function isAttendanceManager(actor: AttendanceActor): boolean {
  if (actor.machine) return true;
  return !!actor.role && (ATTENDANCE_MANAGER_ROLES as readonly string[]).includes(actor.role);
}

export type AttendanceScope =
  | { ok: true; employeeId: number | undefined }
  | { ok: false; error: string };

/**
 * 決定這次請求可以操作哪位員工的出勤資料。
 * 人資、管理角色：照請求的（沒指定就是全部）。其他人：只能是自己綁定的員工。
 */
export function attendanceScope(actor: AttendanceActor, requestedEmployeeId: number | undefined): AttendanceScope {
  if (isAttendanceManager(actor)) return { ok: true, employeeId: requestedEmployeeId };
  if (!actor.employeeId) return { ok: false, error: "這個帳號還沒綁定員工，不能打卡，請聯絡管理員" };
  if (requestedEmployeeId !== undefined && requestedEmployeeId !== actor.employeeId) {
    return { ok: false, error: "只能查詢或打自己的卡" };
  }
  return { ok: true, employeeId: actor.employeeId };
}
