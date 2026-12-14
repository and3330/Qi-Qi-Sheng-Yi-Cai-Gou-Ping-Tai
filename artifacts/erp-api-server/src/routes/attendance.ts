import { Router, type IRouter } from "express";
import { pgErrorCode, pgErrorConstraint } from "../lib/pg-error";
import { eq, and, sql, gte, lte, desc, isNull } from "drizzle-orm";
import { ListAttendanceQueryParams } from "@workspace/erp-api-zod";
import { requireAuth, requireRole, sessionEmployeeScope } from "../middleware/require-auth";
import { db, attendanceTable, punchRequestsTable, notificationsTable, adminUsersTable, employeesTable, shiftTypesTable, leavesTable, clockInLocationsTable, activitiesTable, compTimeEntriesTable, payrollSettingsTable, salarySlipsTable } from "@workspace/erp-db";
import { addDays, computeCheckout, isDateString, isTimeString, lateMinutesFor, shiftTimeline, summarizeMonth, taipeiToday, type ShiftLike } from "../lib/hr-rules";
import { loadCompTime, loadHolidays, regularAllowancesByEmployee } from "../lib/hr-data";
import {
  DAY_TYPE_LABELS, allocateCompTime, compTimeExpiry, dayTypeOf, effectiveOvertimeRates, hourlyWageBase, hoursToMinutes, overtimeNatureMinutes,
} from "../lib/payroll-rules";
import { machineOnly } from "../lib/api-key-user";
import { NFC_METHOD, checkNfcPunch, distanceMeters, distanceText, isNfcToken } from "../lib/nfc-clock-in";
import { attendanceScope, isAttendanceManager, type AttendanceActor } from "../lib/attendance-access";
import { PUNCH_REQUEST_MAX_DAYS_BACK, canReviewPunchRequest, mergedPunchTimes, punchRequestText, readPunchRequest } from "../lib/punch-requests";

const router: IRouter = Router();
router.use("/attendance", requireAuth);

const HR_ROLES = ["owner", "admin", "hr_admin"] as const;

function attendanceActor(req: Parameters<typeof sessionEmployeeScope>[0]): AttendanceActor {
  const u = req.session?.user;
  return { machine: machineOnly(req), role: u?.role, employeeId: u?.employeeId ?? null };
}

/**
 * 確認這次請求可以操作哪位員工的出勤資料，回傳最終可用的員工 id（不行就回應錯誤）。
 * 打卡每個人都能用：綁了員工的帳號一律可以打自己的卡、看自己的出勤，不看角色。
 */
function resolveEmployeeScope(req: Parameters<typeof sessionEmployeeScope>[0], res: import("express").Response, requestedEmployeeId: number | undefined): { blocked: boolean; employeeId?: number } {
  const scope = attendanceScope(attendanceActor(req), requestedEmployeeId);
  if (!scope.ok) {
    res.status(403).json({ error: scope.error });
    return { blocked: true };
  }
  return { blocked: false, employeeId: scope.employeeId };
}

/** 動到別人的出勤資料：要人資或管理角色 */
function requireAttendanceRole(req: Parameters<typeof sessionEmployeeScope>[0], res: import("express").Response): boolean {
  if (isAttendanceManager(attendanceActor(req))) return true;
  res.status(403).json({ error: "權限不足" });
  return false;
}

/**
 * 打卡只能打自己的（老闆 2026-12-06）：登入帳號（含綁使用者的金鑰）只能替自己綁定的員工打上下班卡，
 * 管理員、人資也一樣；別人忘記打卡要走「補登」。沒有對應使用者的機器金鑰（共用打卡機）不受限。
 */
function selfPunchOnly(req: Parameters<typeof sessionEmployeeScope>[0], res: import("express").Response, targetEmployeeId: number): boolean {
  if (machineOnly(req)) return true;
  const own = req.session?.user?.employeeId ?? null;
  if (!own) { res.status(403).json({ error: "這個帳號還沒綁定員工，不能打卡，請聯絡管理員" }); return false; }
  if (own !== targetEmployeeId) { res.status(403).json({ error: "只能打自己的卡；別人忘記打卡請用「補登」" }); return false; }
  return true;
}

type ResolvedShift = ShiftLike & { id: number | null; name: string };

const FALLBACK_SHIFT: ResolvedShift = {
  id: null,
  name: "標準班制",
  startTime: "09:00",
  endTime: "18:00",
  breakStart: "12:00",
  breakEnd: "13:00",
  workingHours: "8",
};

function taipeiNow(): { date: string; time: string } {
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date());
  return { date: taipeiToday(), time };
}

function locationString(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (value && typeof value === "object" && "lat" in value && "lng" in value) {
    const { lat, lng } = value as { lat: unknown; lng: unknown };
    if (Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) return `${lat},${lng}`;
  }
  return null;
}

function parseCoords(value: string | null): { lat: number; lng: number } | null {
  if (!value) return null;
  const [lat, lng] = value.split(",").map(Number);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng };
}

async function employeeShift(employeeId: number) {
  const [employee] = await db.select({
    id: employeesTable.id,
    shiftTypeId: employeesTable.shiftTypeId,
    status: employeesTable.status,
  }).from(employeesTable).where(eq(employeesTable.id, employeeId));
  if (!employee) return { employee: null, shift: FALLBACK_SHIFT };

  if (!employee.shiftTypeId) return { employee, shift: FALLBACK_SHIFT };
  const [shift] = await db.select().from(shiftTypesTable).where(eq(shiftTypesTable.id, employee.shiftTypeId));
  return { employee, shift: (shift as ResolvedShift | undefined) || FALLBACK_SHIFT };
}

/** 打卡紀錄當時用的班別（紀錄上有存就用那個，沒有就用員工目前的班別） */
async function shiftForRecord(record: { shiftTypeId: number | null; employeeId: number }): Promise<ResolvedShift> {
  if (record.shiftTypeId) {
    const [snapshot] = await db.select().from(shiftTypesTable).where(eq(shiftTypesTable.id, record.shiftTypeId));
    if (snapshot) return snapshot as ResolvedShift;
  }
  return (await employeeShift(record.employeeId)).shift;
}

const numeric = <T extends { workingHours: string | null; overtimeHours: string | null }>(r: T) => ({
  ...r,
  workingHours: r.workingHours ? Number(r.workingHours) : null,
  overtimeHours: Number(r.overtimeHours || 0),
});

router.get("/attendance/today-state", async (req, res): Promise<void> => {
  let employeeId = Number(req.query.employeeId);
  const date = String(req.query.date || "");
  if (!Number.isInteger(employeeId) || !isDateString(date)) {
    res.status(400).json({ error: "員工與日期格式不正確" });
    return;
  }
  // 只能查自己的今日狀態；人資、管理角色可以查別人的
  const scoped = resolveEmployeeScope(req, res, employeeId);
  if (scoped.blocked) return;
  if (scoped.employeeId !== undefined) employeeId = scoped.employeeId;
  const { employee, shift } = await employeeShift(employeeId);
  if (!employee) { res.status(404).json({ error: "找不到員工" }); return; }
  let [record] = await db.select().from(attendanceTable).where(and(
    eq(attendanceTable.employeeId, employeeId),
    eq(attendanceTable.date, date),
  ));
  // 跨夜班：過了午夜才下班，昨天那筆還沒打下班卡的紀錄才是「這一班」
  if (!record && shiftTimeline(shift).overnight) {
    const [open] = await db.select().from(attendanceTable).where(and(
      eq(attendanceTable.employeeId, employeeId),
      eq(attendanceTable.date, addDays(date, -1)),
      isNull(attendanceTable.checkOut),
    ));
    if (open?.checkIn) record = open;
  }
  res.json({
    record: record ? numeric(record) : null,
    shift: {
      id: shift.id,
      name: shift.name,
      startTime: shift.startTime,
      endTime: shift.endTime,
      breakStart: shift.breakStart,
      breakEnd: shift.breakEnd,
      workingHours: Number(shift.workingHours),
    },
  });
});

router.get("/attendance/monthly-summary", async (req, res): Promise<void> => {
  const year = Number(req.query.year);
  const month = Number(req.query.month);
  let employeeId = req.query.employeeId !== undefined ? Number(req.query.employeeId) : undefined;
  // 只能看自己的月結；人資、管理角色可以看全部
  const scoped = resolveEmployeeScope(req, res, employeeId);
  if (scoped.blocked) return;
  employeeId = scoped.employeeId;
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12 ||
      (employeeId !== undefined && !Number.isInteger(employeeId))) {
    res.status(400).json({ error: "年月或員工格式不正確" });
    return;
  }
  const startDate = `${year}-${String(month).padStart(2, "0")}-01`;
  const endDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const endDate = `${year}-${String(month).padStart(2, "0")}-${String(endDay).padStart(2, "0")}`;

  const [allEmployees, attendance, leaves, holidays] = await Promise.all([
    db.select({
      id: employeesTable.id,
      employeeId: employeesTable.employeeId,
      firstName: employeesTable.firstName,
      lastName: employeesTable.lastName,
      status: employeesTable.status,
      dateOfJoining: employeesTable.dateOfJoining,
      resignationDate: employeesTable.resignationDate,
    }).from(employeesTable).where(employeeId !== undefined ? eq(employeesTable.id, employeeId) : undefined),
    db.select().from(attendanceTable).where(and(
      gte(attendanceTable.date, startDate),
      lte(attendanceTable.date, endDate),
      ...(employeeId !== undefined ? [eq(attendanceTable.employeeId, employeeId)] : []),
    )),
    db.select().from(leavesTable).where(and(
      eq(leavesTable.status, "Approved"),
      lte(leavesTable.fromDate, endDate),
      gte(leavesTable.toDate, startDate),
      ...(employeeId !== undefined ? [eq(leavesTable.employeeId, employeeId)] : []),
    )),
    loadHolidays(startDate, endDate),
  ]);
  // 在職的，加上這個月才離職的（離職當月還是要結算）
  const employees = allEmployees.filter(e => e.status === "Active" || (e.resignationDate && e.resignationDate >= startDate));
  const today = taipeiToday();

  const rows = employees.map(employee => {
    const summary = summarizeMonth({
      year, month, today,
      joinDate: employee.dateOfJoining, resignationDate: employee.resignationDate, holidays,
      records: attendance.filter(a => a.employeeId === employee.id),
      approvedLeaves: leaves.filter(l => l.employeeId === employee.id),
    });
    return {
      employeeId: employee.id,
      employeeCode: employee.employeeId,
      employeeName: `${employee.firstName}${employee.lastName}`,
      ...summary,
    };
  });
  const workingDays = rows.length === 1 ? rows[0].workingDays
    : summarizeMonth({ year, month, today, holidays, records: [], approvedLeaves: [] }).workingDays;
  res.json({ year, month, workingDays, holidays: [...holidays].sort(), rows });
});

router.get("/attendance", async (req, res): Promise<void> => {
  const query = ListAttendanceQueryParams.safeParse(req.query);
  // 只能看自己的出勤紀錄；人資、管理角色可以看全部
  const requested = query.success ? query.data.employeeId : undefined;
  const scoped = resolveEmployeeScope(req, res, requested);
  if (scoped.blocked) return;
  const conditions = [];
  if (scoped.employeeId) conditions.push(eq(attendanceTable.employeeId, scoped.employeeId));
  if (query.success && query.data.date) conditions.push(eq(attendanceTable.date, query.data.date));
  // 期間篩選：頁面一律帶期間，避免每次把所有歷史紀錄都撈出來
  if (isDateString(req.query.from)) conditions.push(gte(attendanceTable.date, req.query.from));
  if (isDateString(req.query.to)) conditions.push(lte(attendanceTable.date, req.query.to));

  const records = await db
    .select({
      id: attendanceTable.id,
      employeeId: attendanceTable.employeeId,
      employeeName: sql<string>`${employeesTable.firstName} || ${employeesTable.lastName}`,
      employeeCode: employeesTable.employeeId,
      date: attendanceTable.date,
      status: attendanceTable.status,
      checkIn: attendanceTable.checkIn,
      checkOut: attendanceTable.checkOut,
      workingHours: attendanceTable.workingHours,
      lateMinutes: attendanceTable.lateMinutes,
      earlyLeaveMinutes: attendanceTable.earlyLeaveMinutes,
      overtimeHours: attendanceTable.overtimeHours,
      overtimeChoice: attendanceTable.overtimeChoice,
      shiftTypeId: attendanceTable.shiftTypeId,
      checkInLocation: attendanceTable.checkInLocation,
      checkOutLocation: attendanceTable.checkOutLocation,
      checkInLocationName: attendanceTable.checkInLocationName,
      checkOutLocationName: attendanceTable.checkOutLocationName,
      checkInMethod: attendanceTable.checkInMethod,
      checkOutMethod: attendanceTable.checkOutMethod,
      note: attendanceTable.note,
      createdAt: attendanceTable.createdAt,
    })
    .from(attendanceTable)
    .innerJoin(employeesTable, eq(attendanceTable.employeeId, employeesTable.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(attendanceTable.date), employeesTable.employeeId);

  // 日別（平日／休息日／國定假日／例假）與可以換補休的加班分鐘數：畫面要用來顯示「領加班費／換補休」
  const dates = records.map(r => r.date).sort();
  const holidays = dates.length > 0 ? await loadHolidays(dates[0], dates[dates.length - 1]) : new Set<string>();
  res.json(records.map(r => {
    const dayType = dayTypeOf(r.date, holidays);
    return {
      ...numeric(r), dayType, dayTypeLabel: DAY_TYPE_LABELS[dayType],
      overtimeMinutes: overtimeNatureMinutes(dayType, hoursToMinutes(r.workingHours), hoursToMinutes(r.overtimeHours)),
    };
  }));
});

/** 打卡時間被更正後，已經換成補休的那一筆要跟著改時數（已折發或已休掉的不動） */
async function syncCompEntry(record: typeof attendanceTable.$inferSelect): Promise<void> {
  if (record.overtimeChoice !== "comp") return;
  const [entry] = await db.select().from(compTimeEntriesTable).where(eq(compTimeEntriesTable.attendanceId, record.id));
  if (!entry || entry.settledAt) return;
  const holidays = await loadHolidays(record.date, record.date);
  const minutes = overtimeNatureMinutes(dayTypeOf(record.date, holidays), hoursToMinutes(record.workingHours), hoursToMinutes(record.overtimeHours));
  if (minutes === entry.minutes) return;
  const { entries, uses } = await loadCompTime(record.employeeId);
  const used = allocateCompTime(entries, uses).used.get(entry.id) || 0;
  if (minutes <= 0 && used === 0) {
    await db.delete(compTimeEntriesTable).where(eq(compTimeEntriesTable.id, entry.id));
    await db.update(attendanceTable).set({ overtimeChoice: "pay" }).where(eq(attendanceTable.id, record.id));
    return;
  }
  // 已經休掉的時數不能再減少
  await db.update(compTimeEntriesTable).set({ minutes: Math.max(minutes, used, 1) }).where(eq(compTimeEntriesTable.id, entry.id));
}

// 加班要領加班費還是換補休（勞基法第 32-1 條：依勞工意願選擇，1 小時換 1 小時）
router.put("/attendance/:id/overtime-choice", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const choice = req.body?.choice;
  if (!Number.isInteger(id) || (choice !== "pay" && choice !== "comp")) { res.status(400).json({ error: "請選擇領加班費或換補休" }); return; }
  const [record] = await db.select().from(attendanceTable).where(eq(attendanceTable.id, id));
  if (!record) { res.status(404).json({ error: "找不到打卡紀錄" }); return; }
  // 本人可以選自己的；其他人要人資角色
  const scope = sessionEmployeeScope(req);
  const own = (scope.isEmployee ? scope.employeeId : req.session?.user?.employeeId) === record.employeeId;
  if (!own) {
    if (scope.isEmployee) { res.status(403).json({ error: "只能選擇自己的加班" }); return; }
    if (!requireAttendanceRole(req, res)) return;
  }
  if (!record.checkOut) { res.status(400).json({ error: "這一天還沒有下班打卡，沒有加班時數" }); return; }
  if (record.overtimeChoice === choice) { res.json(numeric(record)); return; }

  const [year, month] = [Number(record.date.slice(0, 4)), Number(record.date.slice(5, 7))];
  const [slip] = await db.select({ id: salarySlipsTable.id }).from(salarySlipsTable).where(and(
    eq(salarySlipsTable.employeeId, record.employeeId), eq(salarySlipsTable.year, year), eq(salarySlipsTable.month, month),
  ));
  if (slip) { res.status(409).json({ error: `${year} 年 ${month} 月的薪資單已經產生，加班費已經算進去了；要改請先請人資刪除那張草稿薪資單` }); return; }

  const holidays = await loadHolidays(record.date, record.date);
  const dayType = dayTypeOf(record.date, holidays);
  const minutes = overtimeNatureMinutes(dayType, hoursToMinutes(record.workingHours), hoursToMinutes(record.overtimeHours));
  const actor = req.session?.user?.username || "api";

  if (choice === "comp") {
    if (minutes <= 0) { res.status(400).json({ error: "這一天沒有可以換補休的加班時數" }); return; }
    const [[emp], [settings], regular] = await Promise.all([
      db.select().from(employeesTable).where(eq(employeesTable.id, record.employeeId)),
      db.select().from(payrollSettingsTable).orderBy(payrollSettingsTable.id).limit(1),
      regularAllowancesByEmployee([record.employeeId]),
    ]);
    if (!emp) { res.status(404).json({ error: "找不到員工" }); return; }
    const rates = effectiveOvertimeRates(Number(settings?.otRate1), Number(settings?.otRate2));
    const hourlyWage = hourlyWageBase(Number(emp.salary) || 0, regular.get(emp.id) || 0, settings?.monthlyDivisor || 240);
    const expiresOn = compTimeExpiry(record.date, emp.dateOfJoining, settings?.compTimeExpiryMonths ?? null);
    const updated = await db.transaction(async (tx) => {
      await tx.insert(compTimeEntriesTable).values({
        employeeId: record.employeeId, attendanceId: record.id, workDate: record.date, dayType, minutes,
        hourlyWage: hourlyWage.toFixed(4), rate1: rates.rate1.toFixed(4), rate2: rates.rate2.toFixed(4),
        expiresOn, createdBy: actor,
      });
      const [row] = await tx.update(attendanceTable).set({ overtimeChoice: "comp" }).where(eq(attendanceTable.id, id)).returning();
      return row;
    });
    await db.insert(activitiesTable).values({
      type: "update", title: "加班換補休", module: "HR",
      description: `${actor} 把員工 #${record.employeeId} ${record.date} 的加班 ${Math.round((minutes / 60) * 100) / 100} 小時換成補休（期限 ${expiresOn}）`,
    });
    res.json({ ...numeric(updated), compHours: Math.round((minutes / 60) * 100) / 100, expiresOn });
    return;
  }

  // 改回領加班費：補休還沒用掉、也還沒折發才可以
  const [entry] = await db.select().from(compTimeEntriesTable).where(eq(compTimeEntriesTable.attendanceId, record.id));
  if (entry) {
    if (entry.settledAt) { res.status(409).json({ error: "這筆補休已經到期折發工資，不能再改" }); return; }
    const { entries, uses } = await loadCompTime(record.employeeId);
    if ((allocateCompTime(entries, uses).used.get(entry.id) || 0) > 0) {
      res.status(409).json({ error: "這筆補休已經請過假（或有待審的補休假單），不能改回領加班費" }); return;
    }
  }
  const updated = await db.transaction(async (tx) => {
    if (entry) await tx.delete(compTimeEntriesTable).where(eq(compTimeEntriesTable.id, entry.id));
    const [row] = await tx.update(attendanceTable).set({ overtimeChoice: "pay" }).where(eq(attendanceTable.id, id)).returning();
    return row;
  });
  await db.insert(activitiesTable).values({
    type: "update", title: "補休改回加班費", module: "HR",
    description: `${actor} 把員工 #${record.employeeId} ${record.date} 的補休改回領加班費`,
  });
  res.json(numeric(updated));
});

router.post("/attendance", async (req, res): Promise<void> => {
  const employeeId = Number(req.body.employeeId);
  const { date, time: checkIn } = taipeiNow();
  if (!Number.isInteger(employeeId)) {
    res.status(400).json({ error: "打卡資料格式不正確" });
    return;
  }
  // 每個人都能替自己打卡（kiosk 共用打卡機是機器金鑰，可替任何人打）
  const scoped = resolveEmployeeScope(req, res, employeeId);
  if (scoped.blocked) return;
  const targetEmployeeId = scoped.employeeId !== undefined ? scoped.employeeId : employeeId;
  if (!selfPunchOnly(req, res, targetEmployeeId)) return;
  const existing = await db.select().from(attendanceTable).where(and(
    eq(attendanceTable.employeeId, targetEmployeeId),
    eq(attendanceTable.date, date),
  ));
  if (existing.length > 0) {
    res.status(409).json({ error: existing[0].checkOut ? "今日已完成上下班打卡，請勿重複打卡" : "今日已上班打卡，請勿重複打卡" });
    return;
  }
  const { employee, shift } = await employeeShift(targetEmployeeId);
  if (!employee) { res.status(404).json({ error: "找不到員工" }); return; }
  if (employee.status !== "Active") { res.status(403).json({ error: "這位員工不是在職狀態，不能打卡" }); return; }

  const checkInLocation = locationString(req.body.location);
  const geofence = await checkGeofence(targetEmployeeId, checkInLocation, req.body.nfcToken);
  if (!geofence.ok) { res.status(geofence.status).json({ error: geofence.error }); return; }
  const lateMinutes = lateMinutesFor(shift, checkIn);
  try {
    const [record] = await db.insert(attendanceTable).values({
      employeeId: targetEmployeeId,
      date,
      status: lateMinutes > 0 ? "Late" : "Present",
      checkIn,
      lateMinutes,
      shiftTypeId: shift.id,
      checkInLocation,
      checkInLocationName: geofence.locationName,
      checkInMethod: geofence.method,
      note: typeof req.body.note === "string" ? req.body.note.trim() || null : null,
    }).returning();
    res.status(201).json({ ...record, workingHours: null, overtimeHours: 0 });
  } catch (error) {
    if (pgErrorCode(error) === "23505" && pgErrorConstraint(error) === "attendance_emp_date_uniq") {
      const [duplicate] = await db.select().from(attendanceTable).where(and(
        eq(attendanceTable.employeeId, targetEmployeeId),
        eq(attendanceTable.date, date),
      ));
      res.status(409).json({ error: duplicate?.checkOut ? "今日已完成上下班打卡，請勿重複打卡" : "今日已上班打卡，請勿重複打卡" });
      return;
    }
    throw error;
  }
});

/** 補登與更正共用的檢查：時間格式、原因必填 */
function readCorrection(body: any): { error: string } | { checkIn: string; checkOut: string | null; reason: string } {
  const checkIn = body?.checkIn;
  const checkOut = body?.checkOut === "" || body?.checkOut == null ? null : body.checkOut;
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  if (!isTimeString(checkIn)) return { error: "請填寫上班時間（例如 09:00）" };
  if (checkOut !== null && !isTimeString(checkOut)) return { error: "下班時間格式不正確（例如 18:00）" };
  if (!reason) return { error: "請填寫補登或更正的原因" };
  return { checkIn, checkOut, reason };
}

function correctedValues(shift: ResolvedShift, checkIn: string, checkOut: string | null) {
  const lateMinutes = lateMinutesFor(shift, checkIn);
  const out = checkOut ? computeCheckout(shift, checkIn, checkOut) : null;
  return {
    checkIn, checkOut,
    status: lateMinutes > 0 ? "Late" : "Present",
    lateMinutes,
    workingHours: out ? String(out.workingHours) : null,
    overtimeHours: String(out?.overtimeHours ?? 0),
    earlyLeaveMinutes: out?.earlyLeaveMinutes ?? 0,
    shiftTypeId: shift.id,
  };
}

// 補登：員工忘記打卡的那一天，由人資補一筆（出勤紀錄依法要保存，補登一定要留原因與經手人）
router.post("/attendance/manual", requireRole(...HR_ROLES), async (req, res): Promise<void> => {
  const employeeId = Number(req.body?.employeeId);
  const date = req.body?.date;
  if (!Number.isInteger(employeeId) || !isDateString(date)) { res.status(400).json({ error: "請選擇員工與日期" }); return; }
  if (date > taipeiToday()) { res.status(400).json({ error: "不能補登未來的日期" }); return; }
  const input = readCorrection(req.body);
  if ("error" in input) { res.status(400).json({ error: input.error }); return; }
  const { employee, shift } = await employeeShift(employeeId);
  if (!employee) { res.status(404).json({ error: "找不到員工" }); return; }
  const actor = req.session?.user?.username || "api";
  try {
    const [record] = await db.insert(attendanceTable).values({
      employeeId, date, ...correctedValues(shift, input.checkIn, input.checkOut),
      note: `〔補登 ${actor}〕${input.reason}`,
    }).returning();
    await db.insert(activitiesTable).values({ type: "create", title: "補登打卡", module: "HR", description: `${actor} 補登員工 #${employeeId} ${date} 的打卡：${input.reason}` });
    res.status(201).json(numeric(record));
  } catch (error) {
    if (pgErrorCode(error) === "23505") { res.status(409).json({ error: "這一天已經有打卡紀錄，請直接更正那一筆" }); return; }
    throw error;
  }
});

// 更正：改上下班時間（例如忘記打下班卡），遲到、工時、加班會重新計算
router.put("/attendance/:id", requireRole(...HR_ROLES), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) { res.status(400).json({ error: "格式不正確" }); return; }
  const input = readCorrection(req.body);
  if ("error" in input) { res.status(400).json({ error: input.error }); return; }
  const [existing] = await db.select().from(attendanceTable).where(eq(attendanceTable.id, id));
  if (!existing) { res.status(404).json({ error: "找不到打卡紀錄" }); return; }
  const shift = await shiftForRecord(existing);
  const actor = req.session?.user?.username || "api";
  const before = `${existing.checkIn || "--"}~${existing.checkOut || "--"}`;
  const [record] = await db.update(attendanceTable).set({
    ...correctedValues(shift, input.checkIn, input.checkOut),
    shiftTypeId: existing.shiftTypeId || shift.id,
    note: [existing.note, `〔更正 ${actor}：原 ${before}〕${input.reason}`].filter(Boolean).join("；"),
  }).where(eq(attendanceTable.id, id)).returning();
  await db.insert(activitiesTable).values({ type: "update", title: "更正打卡", module: "HR", description: `${actor} 更正員工 #${existing.employeeId} ${existing.date} 的打卡（原 ${before}）：${input.reason}` });
  await syncCompEntry(record);
  res.json(numeric(record));
});

router.patch("/attendance/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const { time: checkOut } = taipeiNow();
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "下班打卡資料格式不正確" });
    return;
  }
  const [existing] = await db.select().from(attendanceTable).where(eq(attendanceTable.id, id));

  const checkOutLocation = locationString(req.body.location);
  if (!existing) { res.status(404).json({ error: "找不到打卡紀錄，請先上班打卡" }); return; }
  const scoped = resolveEmployeeScope(req, res, existing.employeeId);
  if (scoped.blocked) return;
  if (!selfPunchOnly(req, res, existing.employeeId)) return;
  if (!existing.checkIn) { res.status(409).json({ error: "尚未上班打卡，無法下班打卡" }); return; }
  if (existing.checkOut) { res.status(409).json({ error: "今日已下班打卡，請勿重複打卡" }); return; }
  const shift = await shiftForRecord(existing);
  // 只能替今天打下班卡（跨夜班可以替昨天那一班打）；更早忘記打的要請人資更正，避免算出一整天的工時
  const today = taipeiToday();
  const isLastNightShift = shiftTimeline(shift).overnight && existing.date === addDays(today, -1);
  if (existing.date !== today && !isLastNightShift) {
    res.status(409).json({ error: `${existing.date} 忘記打下班卡，請聯絡人資更正` }); return;
  }
  const { workingHours, overtimeHours, earlyLeaveMinutes } = computeCheckout(shift, existing.checkIn, checkOut);
  const note = typeof req.body.note === "string"
    ? [existing.note, req.body.note.trim()].filter(Boolean).join("；") || null
    : existing.note;

  const geofence = await checkGeofence(existing.employeeId, checkOutLocation, req.body.nfcToken);
  if (!geofence.ok) { res.status(geofence.status).json({ error: geofence.error }); return; }

  const [record] = await db.update(attendanceTable).set({
    checkOut,
    workingHours: String(workingHours),
    earlyLeaveMinutes,
    overtimeHours: String(overtimeHours),
    shiftTypeId: existing.shiftTypeId || shift.id,
    checkOutLocation,
    checkOutLocationName: geofence.locationName,
    checkOutMethod: geofence.method,
    note,
  }).where(eq(attendanceTable.id, id)).returning();
  res.json({ ...record, workingHours, overtimeHours });
});

// ───────── 補卡申請（老闆 2026-12-09）─────────
// 員工忘記打卡時自己送申請；主管或人資核准後才寫進打卡紀錄，遲到、工時、加班照班別重算。

async function notifyPunchRequester(employeeId: number, title: string, message: string, documentId: number): Promise<void> {
  const [account] = await db.select({ username: adminUsersTable.username }).from(adminUsersTable).where(eq(adminUsersTable.employeeId, employeeId));
  if (!account) return;
  await db.insert(notificationsTable).values({ title, message, type: "approval", module: "HR", documentType: "PunchRequest", documentId, recipient: account.username });
}

const reviewerOf = (req: Parameters<typeof sessionEmployeeScope>[0]) => ({ role: machineOnly(req) ? "owner" : req.session?.user?.role, employeeId: req.session?.user?.employeeId ?? null });
const canReviewAny = (req: Parameters<typeof sessionEmployeeScope>[0]) => canReviewPunchRequest(reviewerOf(req), -1);

// 清單：一般人只看得到自己的；主管、人資看得到全部
router.get("/attendance/punch-requests", async (req, res): Promise<void> => {
  const own = req.session?.user?.employeeId ?? null;
  const all = canReviewAny(req) && req.query.mine !== "1";
  if (!all && !own) { res.json([]); return; }
  const conditions = [];
  if (!all) conditions.push(eq(punchRequestsTable.employeeId, own!));
  if (typeof req.query.status === "string" && req.query.status) conditions.push(eq(punchRequestsTable.status, req.query.status));
  const rows = await db.select({
    id: punchRequestsTable.id, employeeId: punchRequestsTable.employeeId,
    employeeName: sql<string>`${employeesTable.firstName} || ${employeesTable.lastName}`, employeeCode: employeesTable.employeeId,
    date: punchRequestsTable.date, checkIn: punchRequestsTable.checkIn, checkOut: punchRequestsTable.checkOut, reason: punchRequestsTable.reason,
    status: punchRequestsTable.status, reviewedBy: punchRequestsTable.reviewedBy, reviewNote: punchRequestsTable.reviewNote, createdAt: punchRequestsTable.createdAt,
  }).from(punchRequestsTable).innerJoin(employeesTable, eq(punchRequestsTable.employeeId, employeesTable.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined).orderBy(desc(punchRequestsTable.createdAt)).limit(300);
  res.json(rows.map(r => ({ ...r, canReview: r.status === "Pending" && canReviewPunchRequest(reviewerOf(req), r.employeeId) })));
});

// 送出申請：只能替自己申請
router.post("/attendance/punch-requests", async (req, res): Promise<void> => {
  const own = req.session?.user?.employeeId ?? null;
  if (!own) { res.status(403).json({ error: "這個帳號還沒綁定員工，不能申請補卡，請聯絡管理員" }); return; }
  const today = taipeiToday();
  const input = readPunchRequest(req.body, today, addDays(today, -PUNCH_REQUEST_MAX_DAYS_BACK));
  if ("error" in input) { res.status(400).json({ error: input.error }); return; }
  const [existing] = await db.select().from(attendanceTable).where(and(eq(attendanceTable.employeeId, own), eq(attendanceTable.date, input.date)));
  const merged = mergedPunchTimes(input, existing ?? null);
  if ("error" in merged) { res.status(400).json({ error: merged.error }); return; }
  const [pending] = await db.select({ id: punchRequestsTable.id }).from(punchRequestsTable)
    .where(and(eq(punchRequestsTable.employeeId, own), eq(punchRequestsTable.date, input.date), eq(punchRequestsTable.status, "Pending")));
  if (pending) { res.status(409).json({ error: "這一天已經有一張待審的補卡申請，請先撤回或等審核結果" }); return; }
  const username = req.session?.user?.username || "api";
  const [created] = await db.insert(punchRequestsTable).values({ employeeId: own, ...input, requestedBy: username }).returning();
  await db.insert(activitiesTable).values({ type: "create", title: "申請補卡", module: "HR", description: `${username} 申請補卡 ${punchRequestText(input)}：${input.reason}` });
  res.status(201).json(created);
});

// 撤回：本人撤回還沒審的
router.patch("/attendance/punch-requests/:id/cancel", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const own = req.session?.user?.employeeId ?? null;
  const [existing] = Number.isInteger(id) ? await db.select().from(punchRequestsTable).where(eq(punchRequestsTable.id, id)) : [];
  if (!existing) { res.status(404).json({ error: "找不到這張補卡申請" }); return; }
  if (existing.employeeId !== own) { res.status(403).json({ error: "只能撤回自己的補卡申請" }); return; }
  const [record] = await db.update(punchRequestsTable).set({ status: "Cancelled" })
    .where(and(eq(punchRequestsTable.id, id), eq(punchRequestsTable.status, "Pending"))).returning();
  if (!record) { res.status(409).json({ error: "這張申請已經審過了，不能撤回" }); return; }
  res.json(record);
});

// 審核：核准就寫進打卡紀錄（那一天沒有紀錄就新增，有就更正），駁回要寫原因
router.patch("/attendance/punch-requests/:id/review", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const status = req.body?.status;
  if (!Number.isInteger(id) || (status !== "Approved" && status !== "Rejected")) { res.status(400).json({ error: "只能核准或駁回" }); return; }
  const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 300) : "";
  if (status === "Rejected" && !note) { res.status(400).json({ error: "駁回請填寫原因，讓申請人知道為什麼" }); return; }
  const [request] = await db.select().from(punchRequestsTable).where(eq(punchRequestsTable.id, id));
  if (!request) { res.status(404).json({ error: "找不到這張補卡申請" }); return; }
  if (!canReviewPunchRequest(reviewerOf(req), request.employeeId)) { res.status(403).json({ error: "只有主管或人資可以審補卡，而且不能審自己的申請" }); return; }
  if (request.status !== "Pending") { res.status(409).json({ error: "這張申請已經處理過了" }); return; }
  const actor = req.session?.user?.username || "api";

  let attendance: typeof attendanceTable.$inferSelect | null = null;
  try {
    attendance = await db.transaction(async (tx) => {
      // 先搶下這張申請，兩個人同時按核准時只有一個會成功
      const [claimed] = await tx.update(punchRequestsTable).set({ status, reviewedBy: actor, reviewedAt: new Date(), reviewNote: note || null })
        .where(and(eq(punchRequestsTable.id, id), eq(punchRequestsTable.status, "Pending"))).returning();
      if (!claimed) throw new Error("ALREADY_REVIEWED");
      if (status === "Rejected") return null;
      const [existing] = await tx.select().from(attendanceTable).where(and(eq(attendanceTable.employeeId, request.employeeId), eq(attendanceTable.date, request.date)));
      const merged = mergedPunchTimes(request, existing ?? null);
      if ("error" in merged) throw new Error(merged.error);
      const shift = existing ? await shiftForRecord(existing) : (await employeeShift(request.employeeId)).shift;
      const values = correctedValues(shift, merged.checkIn, merged.checkOut);
      const stamp = `〔補卡申請 #${id}，${actor} 核准${existing ? `：原 ${existing.checkIn || "--"}~${existing.checkOut || "--"}` : ""}〕${request.reason}`;
      const [saved] = existing
        ? await tx.update(attendanceTable).set({ ...values, shiftTypeId: existing.shiftTypeId || shift.id, note: [existing.note, stamp].filter(Boolean).join("；") }).where(eq(attendanceTable.id, existing.id)).returning()
        : await tx.insert(attendanceTable).values({ employeeId: request.employeeId, date: request.date, ...values, note: stamp }).returning();
      await tx.update(punchRequestsTable).set({ attendanceId: saved.id }).where(eq(punchRequestsTable.id, id));
      return saved;
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "ALREADY_REVIEWED") { res.status(409).json({ error: "這張申請已經處理過了" }); return; }
    if (pgErrorCode(error) === "23505") { res.status(409).json({ error: "這一天剛好有人打了卡，請重新整理後再核准一次" }); return; }
    if (message.includes("時間")) { res.status(400).json({ error: message }); return; }
    throw error;
  }
  if (attendance) await syncCompEntry(attendance);
  await db.insert(activitiesTable).values({ type: "update", title: status === "Approved" ? "核准補卡" : "駁回補卡", module: "HR", description: `${actor} ${status === "Approved" ? "核准" : "駁回"}員工 #${request.employeeId} 的補卡申請 ${punchRequestText(request)}${note ? `：${note}` : ""}` });
  await notifyPunchRequester(request.employeeId, status === "Approved" ? "補卡已核准" : "補卡已駁回",
    `您的補卡申請（${punchRequestText(request)}）${status === "Approved" ? "已核准，打卡紀錄已更新" : `已被駁回：${note}`}`, id);
  res.json({ id, status, attendanceId: attendance?.id ?? null });
});

export default router;


type GeofenceResult =
  | { ok: true; locationName: string | null; method: string | null }
  | { ok: false; status: number; error: string };

async function checkGeofence(employeeId: number, location: string | null, nfcToken?: unknown): Promise<GeofenceResult> {
  const [employee] = await db.select({ geofenceExempt: employeesTable.geofenceExempt })
    .from(employeesTable).where(eq(employeesTable.id, employeeId));
  const exempt = Boolean(employee?.geofenceExempt);
  const coords = parseCoords(location);

  // 碰 NFC 貼紙打卡：貼紙代碼要有效，而且人要在那個地點的範圍內
  if (nfcToken !== undefined && nfcToken !== null && nfcToken !== "") {
    const [zone] = isNfcToken(nfcToken)
      ? await db.select().from(clockInLocationsTable).where(and(
          eq(clockInLocationsTable.nfcToken, nfcToken),
          eq(clockInLocationsTable.isActive, true),
        ))
      : [];
    const result = checkNfcPunch(
      zone ? { name: zone.name, latitude: Number(zone.latitude), longitude: Number(zone.longitude), radiusMeters: zone.radiusMeters } : null,
      coords,
      exempt,
    );
    return result.ok ? { ok: true, locationName: result.locationName, method: NFC_METHOD } : result;
  }

  const zones = await db.select().from(clockInLocationsTable).where(eq(clockInLocationsTable.isActive, true));
  if (zones.length === 0) return { ok: true, locationName: null, method: null };
  if (exempt) return { ok: true, locationName: null, method: null };

  if (!coords) {
    return { ok: false, status: 400, error: "無法取得您的 GPS 位置，請開啟定位權限後再打卡" };
  }
  let nearest: { name: string; distance: number; radius: number } | null = null;
  for (const zone of zones) {
    const distance = distanceMeters(coords, { lat: Number(zone.latitude), lng: Number(zone.longitude) });
    if (!nearest || distance - zone.radiusMeters < nearest.distance - nearest.radius) {
      nearest = { name: zone.name, distance, radius: zone.radiusMeters };
    }
    if (distance <= zone.radiusMeters) return { ok: true, locationName: zone.name, method: null };
  }
  return {
    ok: false,
    status: 403,
    error: `您不在允許的打卡範圍內：距離「${nearest!.name}」約 ${distanceText(nearest!.distance)}（允許範圍 ${nearest!.radius} 公尺）`,
  };
}
