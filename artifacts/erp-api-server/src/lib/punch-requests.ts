import { isDateString, isTimeString } from "./hr-rules";

/**
 * 補卡申請（老闆 2026-12-09）：員工忘記打卡時自己送申請，主管或人資核准後才寫進打卡紀錄。
 * 這裡只放不碰資料庫的判斷，方便測試。
 */
export const PUNCH_REQUEST_REVIEWER_ROLES = ["owner", "admin", "hr_admin", "manager"] as const;
/** 最多可以補多久以前的卡 */
export const PUNCH_REQUEST_MAX_DAYS_BACK = 62;

export interface PunchRequestInput { date: string; checkIn: string | null; checkOut: string | null; reason: string }

const blank = (value: unknown) => value === undefined || value === null || value === "";

/** 檢查申請內容，回傳整理好的資料或錯誤說明 */
export function readPunchRequest(body: any, today: string, earliest: string): PunchRequestInput | { error: string } {
  const date = body?.date;
  if (!isDateString(date)) return { error: "請選擇要補卡的日期" };
  if (date > today) return { error: "不能補未來的日期" };
  if (date < earliest) return { error: `只能補 ${earliest} 之後的卡，更早的請找人資` };
  const checkIn = blank(body?.checkIn) ? null : body.checkIn;
  const checkOut = blank(body?.checkOut) ? null : body.checkOut;
  if (checkIn !== null && !isTimeString(checkIn)) return { error: "上班時間格式不正確（例如 09:00）" };
  if (checkOut !== null && !isTimeString(checkOut)) return { error: "下班時間格式不正確（例如 18:00）" };
  if (checkIn === null && checkOut === null) return { error: "上班時間、下班時間至少要填一個" };
  const reason = typeof body?.reason === "string" ? body.reason.trim().slice(0, 300) : "";
  if (!reason) return { error: "請填寫補卡原因" };
  return { date, checkIn, checkOut, reason };
}

/**
 * 核准時實際要寫進打卡紀錄的時間：申請有填的用申請的，沒填的沿用原本紀錄上的。
 * 那一天完全沒有紀錄、又沒有填上班時間，就沒辦法補。
 */
export function mergedPunchTimes(request: { checkIn: string | null; checkOut: string | null }, existing: { checkIn: string | null; checkOut: string | null } | null): { checkIn: string; checkOut: string | null } | { error: string } {
  const checkIn = request.checkIn ?? existing?.checkIn ?? null;
  const checkOut = request.checkOut ?? existing?.checkOut ?? null;
  if (!checkIn) return { error: "這一天沒有上班打卡紀錄，補卡申請要填上班時間" };
  if (checkOut && checkOut <= checkIn) return { error: "下班時間要晚於上班時間" };
  return { checkIn, checkOut };
}

/** 誰可以審這張申請：主管與人資可以審，但不能審自己的（老闆、最高管理員例外） */
export function canReviewPunchRequest(actor: { role?: string | null; employeeId?: number | null }, requestEmployeeId: number): boolean {
  const role = actor.role || "";
  if (role === "super_admin" || role === "owner") return true;
  if (!(PUNCH_REQUEST_REVIEWER_ROLES as readonly string[]).includes(role)) return false;
  return actor.employeeId !== requestEmployeeId;
}

export function punchRequestText(request: { date: string; checkIn: string | null; checkOut: string | null }): string {
  return `${request.date} ${[request.checkIn ? `上班 ${request.checkIn}` : "", request.checkOut ? `下班 ${request.checkOut}` : ""].filter(Boolean).join("、")}`;
}
