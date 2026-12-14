import { Router, type IRouter } from "express";
import { addDays, leaveDaysWithin, summarizeMonth, taipeiToday, SICK_LEAVE_TYPES } from "../lib/hr-rules";
import { annualLeavePayoutsFor, compTimePayoutsFor, loadHolidays } from "../lib/hr-data";
import {
  computeMonthlyOvertime, computeSlipAmounts, dailyWageBase, effectiveOvertimeRates, hourlyWageBase, hoursToMinutes,
  type BracketType,
} from "../lib/payroll-rules";
import { bankFeeLines, cashLineAccount, parseBankFee, payrollJournalAmounts } from "../lib/cash-accounts";
import { assertPeriodOpen } from "../lib/auto-journal";
import { todayTaipei } from "../lib/inventory-journal";
import { isMissingProject, PROJECT_REQUIRED_MESSAGE } from "../middleware/project-required";
import { eq, and, sql, gte, lte, lt, inArray, isNull } from "drizzle-orm";
import { db, salarySlipsTable, employeesTable, insuranceBracketsTable, journalEntriesTable, payrollSettingsTable, attendanceTable, leavesTable, salaryComponentsTable, employeeSalaryComponentsTable, leaveGrantsTable, compTimeEntriesTable } from "@workspace/erp-db";
import { summarizeComponents, type ComponentLine } from "../lib/salary-components";
import { requireRole, sessionEmployeeScope } from "../middleware/require-auth";
import { resolveJournalLinesStrict } from "../lib/auto-journal";
import { finitePayrollAmount, positiveBaseSalary, validatePayrollIdentity } from "./payroll-guards";
import { assertDeletableDraft } from "../lib/document-rules";
import { partyLineText } from "../lib/voucher-entry-text";

const PAYROLL_ROLES = ["owner", "admin", "hr_admin", "finance_admin"] as const;

const router: IRouter = Router();
// GET 開放給員工自助帳號查自己的薪資單（handler 內強制範圍），其他操作僅限薪資相關角色
/** 不是薪資相關角色、但帳號有綁員工的人（主管、業務…）：只能看自己的薪資單列表 */
function ownSlipsOnly(req: any): number | null {
  const u = req.session?.user;
  if (!u?.employeeId || u.role === "super_admin" || (PAYROLL_ROLES as readonly string[]).includes(u.role)) return null;
  return u.employeeId;
}
router.use("/salary-slips", (req, res, next) => {
  if (req.method === "GET" && sessionEmployeeScope(req).isEmployee) { next(); return; }
  if (req.method === "GET" && req.path === "/" && ownSlipsOnly(req)) { next(); return; }
  requireRole(...PAYROLL_ROLES)(req, res, next);
});
router.use("/payroll-settings", requireRole(...PAYROLL_ROLES));

// ---- 薪資計算設定（單例）----
async function getSettings() {
  const [row] = await db.select().from(payrollSettingsTable).orderBy(payrollSettingsTable.id).limit(1);
  if (row) return row;
  const [created] = await db.insert(payrollSettingsTable).values({}).returning();
  return created;
}

router.get("/payroll-settings", async (_req, res): Promise<void> => {
  res.json(await getSettings());
});

router.put("/payroll-settings", async (req, res): Promise<void> => {
  const current = await getSettings();
  const { monthlyDivisor, otRate1, otRate2, otThresholdHours, lateDeductionEnabled, absenceDeductionEnabled, occupationalAccidentRate, compTimeExpiryMonths } = req.body;
  const patch: Record<string, unknown> = {};
  if (monthlyDivisor !== undefined) {
    const d = Number(monthlyDivisor);
    if (!Number.isFinite(d) || d <= 0) { res.status(400).json({ error: "monthlyDivisor 必須為正數" }); return; }
    patch.monthlyDivisor = Math.round(d);
  }
  if (otRate1 !== undefined) {
    const r = Number(otRate1);
    if (!Number.isFinite(r) || r <= 0) { res.status(400).json({ error: "otRate1 必須為正數" }); return; }
    patch.otRate1 = String(r);
  }
  if (otRate2 !== undefined) {
    const r = Number(otRate2);
    if (!Number.isFinite(r) || r <= 0) { res.status(400).json({ error: "otRate2 必須為正數" }); return; }
    patch.otRate2 = String(r);
  }
  if (otThresholdHours !== undefined) {
    const t = Number(otThresholdHours);
    if (!Number.isFinite(t) || t < 0) { res.status(400).json({ error: "otThresholdHours 不可為負" }); return; }
    patch.otThresholdHours = String(t);
  }
  if (lateDeductionEnabled !== undefined) patch.lateDeductionEnabled = Boolean(lateDeductionEnabled);
  if (absenceDeductionEnabled !== undefined) patch.absenceDeductionEnabled = Boolean(absenceDeductionEnabled);
  // 職災保險費率（%）：依行業別不同，照勞保局繳款單填；清空 = 不計算
  if (occupationalAccidentRate !== undefined) {
    if (occupationalAccidentRate === null || occupationalAccidentRate === "") patch.occupationalAccidentRate = null;
    else {
      const r = Number(occupationalAccidentRate);
      if (!Number.isFinite(r) || r < 0 || r > 10) { res.status(400).json({ error: "職災保險費率請填 0 到 10 之間的百分比（例如 0.11）" }); return; }
      patch.occupationalAccidentRate = String(r);
    }
  }
  // 補休期限（月）：清空 = 到特休年度的最後一天
  if (compTimeExpiryMonths !== undefined) {
    if (compTimeExpiryMonths === null || compTimeExpiryMonths === "") patch.compTimeExpiryMonths = null;
    else {
      const m = Number(compTimeExpiryMonths);
      if (!Number.isInteger(m) || m < 1 || m > 12) { res.status(400).json({ error: "補休期限請填 1 到 12 個月，或留空" }); return; }
      patch.compTimeExpiryMonths = m;
    }
  }
  if (Object.keys(patch).length === 0) { res.json(current); return; }
  const [updated] = await db.update(payrollSettingsTable).set(patch).where(eq(payrollSettingsTable.id, current.id)).returning();
  res.json(updated);
});

// ---- 出勤薪資基礎：彙總當月出勤，算出建議加班費/扣款（可重用於單筆與批次）----
type EmployeeRow = typeof employeesTable.$inferSelect;
type PayrollSettingsRow = Awaited<ReturnType<typeof getSettings>>;

async function computeAttendanceBasis(emp: EmployeeRow, year: number, month: number, settings: PayrollSettingsRow) {
  const employeeId = emp.id;
  const startDate = `${year}-${String(month).padStart(2, "0")}-01`;
  const endDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const endDate = `${year}-${String(month).padStart(2, "0")}-${String(endDay).padStart(2, "0")}`;

  const [records, approvedLeaves] = await Promise.all([
    db.select().from(attendanceTable).where(and(
      eq(attendanceTable.employeeId, employeeId),
      gte(attendanceTable.date, startDate),
      lte(attendanceTable.date, endDate),
    )),
    db.select().from(leavesTable).where(and(
      eq(leavesTable.employeeId, employeeId),
      eq(leavesTable.status, "Approved"),
      lte(leavesTable.fromDate, endDate),
      gte(leavesTable.toDate, startDate),
    )),
  ]);

  // 病假全年 30 天內折半：要知道今年這個月以前已經請了幾天
  const yearStart = `${year}-01-01`;
  const [holidays, earlierSick, components] = await Promise.all([
    loadHolidays(yearStart, endDate),
    month === 1 ? Promise.resolve([] as (typeof leavesTable.$inferSelect)[]) : db.select().from(leavesTable).where(and(
      eq(leavesTable.employeeId, employeeId),
      eq(leavesTable.status, "Approved"),
      inArray(leavesTable.leaveType, SICK_LEAVE_TYPES),
      lt(leavesTable.fromDate, startDate),
      gte(leavesTable.toDate, yearStart),
    )),
    loadEmployeeComponents(employeeId),
  ]);
  const sickDaysBeforeMonth = earlierSick.reduce((sum, l) => sum + leaveDaysWithin(l, yearStart, addDays(startDate, -1), holidays), 0);
  const summary = summarizeMonth({
    year, month, today: taipeiToday(),
    joinDate: emp.dateOfJoining, resignationDate: emp.resignationDate, holidays,
    records, approvedLeaves, sickDaysBeforeMonth,
  });
  const { absentDays, totalLateMinutes } = summary;

  // 加班費（勞基法第 24、39、40 條）：平日每小時工資額 =（本薪＋經常性給與的津貼）÷ 240，
  // 依日別（平日／休息日／國定假日／例假）分段計算；選擇換補休的那一天不發加班費
  const monthlySalary = Number(emp.salary) || 0;
  const divisor = settings.monthlyDivisor || 240;
  const regularAllowances = summarizeComponents(components).regularEarnings;
  const overtimeHourlyWage = hourlyWageBase(monthlySalary, regularAllowances, divisor);
  const rates = effectiveOvertimeRates(Number(settings.otRate1), Number(settings.otRate2));
  const overtime = computeMonthlyOvertime({
    records: records.map(r => ({
      date: r.date,
      workedMinutes: hoursToMinutes(r.workingHours),
      overtimeMinutes: hoursToMinutes(r.overtimeHours),
      choice: r.overtimeChoice,
    })),
    holidays, hourlyWage: overtimeHourlyWage, dailyWage: dailyWageBase(monthlySalary, regularAllowances), rates,
  });
  const hoursAt = (rate: number) => overtime.hoursByRate.filter(h => Math.abs(h.rate - Math.round(rate * 100) / 100) < 0.005).reduce((sum, h) => sum + h.hours, 0);

  // 扣款（依設定開關）；遲到、缺勤、請假扣薪照原本的算法用本薪計算
  const hourlyRate = monthlySalary / divisor;
  const lateDeduction = settings.lateDeductionEnabled ? Math.round(totalLateMinutes * hourlyRate / 60) : 0;
  const dailyRate = monthlySalary / 30;
  const absenceDeduction = settings.absenceDeductionEnabled ? Math.round(absentDays * dailyRate) : 0;
  // 請假扣薪（勞工請假規則）：事假、家庭照顧假不給工資；病假（全年 30 天內）、生理假工資折半
  const leaveDeduction = Math.round(summary.unpaidLeaveDays * dailyRate);

  return {
    employeeId, year, month,
    summary,
    // 加班費用的時薪（含經常性津貼）
    hourlyRate: Math.round(overtimeHourlyWage * 100) / 100,
    regularAllowances,
    settings: {
      monthlyDivisor: divisor,
      otRate1: Math.round(rates.rate1 * 100) / 100,
      otRate2: Math.round(rates.rate2 * 100) / 100,
      otRate3: Math.round((rates.rate2 + 1) * 100) / 100,
      otThresholdHours: 2,
      lateDeductionEnabled: settings.lateDeductionEnabled,
      absenceDeductionEnabled: settings.absenceDeductionEnabled,
    },
    overtime: {
      hoursAtRate1: Math.round(hoursAt(rates.rate1) * 100) / 100,
      hoursAtRate2: Math.round(hoursAt(rates.rate2) * 100) / 100,
      hoursAtRate3: Math.round(hoursAt(rates.rate2 + 1) * 100) / 100,
      overtimePay: overtime.overtimePay,
      // 國定假日／例假出勤加發的一日工資
      holidayPay: overtime.holidayPay,
      compHours: Math.round((overtime.compMinutes / 60) * 100) / 100,
      monthlyOvertimeHours: Math.round((overtime.monthlyOvertimeMinutes / 60) * 100) / 100,
      lines: overtime.lines,
      suggestedOvertimePay: overtime.totalPay,
    },
    warnings: overtime.warnings,
    deductions: {
      lateDeduction,
      absenceDeduction,
      leaveDeduction,
      suggestedAttendanceDeduction: lateDeduction + absenceDeduction + leaveDeduction,
    },
  };
}

router.get("/salary-slips/attendance-basis", async (req, res): Promise<void> => {
  const employeeId = Number(req.query.employeeId);
  const year = Number(req.query.year);
  const month = Number(req.query.month);
  if (!Number.isInteger(employeeId) || !Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    res.status(400).json({ error: "employeeId、year、month 格式不正確" }); return;
  }
  const [emp] = await db.select().from(employeesTable).where(eq(employeesTable.id, employeeId));
  if (!emp) { res.status(404).json({ error: "employee not found" }); return; }
  const settings = await getSettings();
  res.json(await computeAttendanceBasis(emp, year, month, settings));
});

// 費率與分擔比例集中在 lib/payroll-rules.ts 的「法定數字」區塊

/** 讀投保級距表，回傳查級距的函式；某一類沒有級距表時回傳 null（由呼叫端決定怎麼辦） */
async function loadBracketLookup(): Promise<(type: BracketType, wage: number) => number | null> {
  const rows = await db.select().from(insuranceBracketsTable).orderBy(insuranceBracketsTable.type, insuranceBracketsTable.level);
  return (type, wage) => {
    const mine = rows.filter(r => r.type === type);
    if (mine.length === 0) return null;
    for (const row of mine) if (wage <= row.insuredAmount) return row.insuredAmount;
    return mine[mine.length - 1].insuredAmount;
  };
}

router.get("/salary-slips", async (req, res): Promise<void> => {
  let employeeId = req.query.employeeId ? Number(req.query.employeeId) : undefined;
  const scope = sessionEmployeeScope(req);
  if (scope.isEmployee) {
    if (!scope.employeeId) { res.status(403).json({ error: "帳號尚未綁定員工，請聯絡管理員" }); return; }
    if (employeeId !== undefined && employeeId !== scope.employeeId) { res.status(403).json({ error: "只能查詢自己的薪資單" }); return; }
    employeeId = scope.employeeId;
  }
  const own = ownSlipsOnly(req);
  if (own) {
    if (employeeId !== undefined && employeeId !== own) { res.status(403).json({ error: "只能查詢自己的薪資單" }); return; }
    employeeId = own;
  }
  // 自己看自己的薪資單：還在草稿（人資還沒確認）的不給看，免得看到還會變的數字
  const selfView = scope.isEmployee || !!own;
  const year = req.query.year ? Number(req.query.year) : undefined;
  const month = req.query.month ? Number(req.query.month) : undefined;

  const conditions = [];
  if (employeeId) conditions.push(eq(salarySlipsTable.employeeId, employeeId));
  if (year) conditions.push(eq(salarySlipsTable.year, year));
  if (month) conditions.push(eq(salarySlipsTable.month, month));
  if (selfView) conditions.push(sql`lower(${salarySlipsTable.status}) <> 'draft'`);

  const rows = await db
    .select({
      id: salarySlipsTable.id,
      employeeId: salarySlipsTable.employeeId,
      employeeName: sql<string>`${employeesTable.firstName} || ${employeesTable.lastName}`,
      employeeCode: employeesTable.employeeId,
      year: salarySlipsTable.year,
      month: salarySlipsTable.month,
      baseSalary: salarySlipsTable.baseSalary,
      overtimePay: salarySlipsTable.overtimePay,
      otherAllowances: salarySlipsTable.otherAllowances,
      components: salarySlipsTable.components,
      otherDeductions: salarySlipsTable.otherDeductions,
      attendanceDeduction: salarySlipsTable.attendanceDeduction,
      attendanceSummary: salarySlipsTable.attendanceSummary,
      grossSalary: salarySlipsTable.grossSalary,
      laborInsuranceBracket: salarySlipsTable.laborInsuranceBracket,
      laborInsuranceEmployee: salarySlipsTable.laborInsuranceEmployee,
      laborInsuranceEmployer: salarySlipsTable.laborInsuranceEmployer,
      healthInsuranceBracket: salarySlipsTable.healthInsuranceBracket,
      healthInsuranceDependents: salarySlipsTable.healthInsuranceDependents,
      healthInsuranceEmployee: salarySlipsTable.healthInsuranceEmployee,
      healthInsuranceEmployer: salarySlipsTable.healthInsuranceEmployer,
      pensionBracket: salarySlipsTable.pensionBracket,
      pensionEmployer: salarySlipsTable.pensionEmployer,
      pensionEmployeeSelfRate: salarySlipsTable.pensionEmployeeSelfRate,
      pensionEmployeeSelf: salarySlipsTable.pensionEmployeeSelf,
      bonus: salarySlipsTable.bonus,
      annualLeavePayout: salarySlipsTable.annualLeavePayout,
      compTimePayout: salarySlipsTable.compTimePayout,
      supplementaryPremiumEmployee: salarySlipsTable.supplementaryPremiumEmployee,
      incomeTaxWithheld: salarySlipsTable.incomeTaxWithheld,
      occupationalInsuranceEmployer: salarySlipsTable.occupationalInsuranceEmployer,
      wageArrearsFundEmployer: salarySlipsTable.wageArrearsFundEmployer,
      supplementaryPremiumEmployer: salarySlipsTable.supplementaryPremiumEmployer,
      calcDetails: salarySlipsTable.calcDetails,
      totalDeductions: salarySlipsTable.totalDeductions,
      netSalary: salarySlipsTable.netSalary,
      status: salarySlipsTable.status,
      note: salarySlipsTable.note,
      createdAt: salarySlipsTable.createdAt,
    })
    .from(salarySlipsTable)
    .innerJoin(employeesTable, eq(salarySlipsTable.employeeId, employeesTable.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(salarySlipsTable.year, salarySlipsTable.month);

  res.json(rows);
});

/** 這位員工薪資結構裡啟用中的項目 */
async function loadEmployeeComponents(employeeId: number): Promise<ComponentLine[]> {
  const rows = await db.select({
    componentId: salaryComponentsTable.id, name: salaryComponentsTable.name, kind: salaryComponentsTable.kind,
    insurable: salaryComponentsTable.insurable, regular: salaryComponentsTable.isRegular, amount: employeeSalaryComponentsTable.amount,
  }).from(employeeSalaryComponentsTable)
    .innerJoin(salaryComponentsTable, eq(salaryComponentsTable.id, employeeSalaryComponentsTable.componentId))
    .where(and(eq(employeeSalaryComponentsTable.employeeId, employeeId), eq(salaryComponentsTable.isActive, true)))
    .orderBy(salaryComponentsTable.sortOrder, salaryComponentsTable.id);
  return rows;
}

/** 這個月薪資單要折發的特休與補休（期滿、到期或離職沒休完的）。只算到今天為止已經確定的。 */
async function pendingPayouts(emp: EmployeeRow, year: number, month: number) {
  const monthEnd = `${year}-${String(month).padStart(2, "0")}-${String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, "0")}`;
  const today = taipeiToday();
  const dayAfterMonthEnd = addDays(monthEnd, 1);
  const asOf = dayAfterMonthEnd < today ? dayAfterMonthEnd : today;
  const [annual, comp] = await Promise.all([annualLeavePayoutsFor(emp, asOf), compTimePayoutsFor(emp, asOf)]);
  return {
    annual, comp,
    annualAmount: annual.reduce((sum, a) => sum + a.amount, 0),
    compAmount: comp.reduce((sum, c) => sum + c.amount, 0),
  };
}
type Payouts = Awaited<ReturnType<typeof pendingPayouts>>;

/** 薪資單存檔後，把折發的特休與補休標記為已結清（記下是哪一張薪資單，刪掉草稿時會還原） */
async function settlePayouts(tx: Pick<typeof db, "update">, slipId: number, payouts: Payouts, options: { annual: boolean; comp: boolean }): Promise<void> {
  if (options.annual) {
    for (const a of payouts.annual) {
      await tx.update(leaveGrantsTable).set({
        settledAt: new Date(), settledDays: String(a.unusedDays), settledAmount: String(a.amount),
        settledNote: `列入薪資單 #${slipId}（未休 ${a.unusedDays} 天 × 一日工資 ${a.dailyWage} 元）`, settledSlipId: slipId,
      }).where(and(eq(leaveGrantsTable.id, a.grantId), isNull(leaveGrantsTable.settledAt)));
    }
  }
  if (options.comp) {
    for (const c of payouts.comp) {
      await tx.update(compTimeEntriesTable).set({
        settledAt: new Date(), settledMinutes: c.minutes, settledAmount: c.amount, settledSlipId: slipId,
      }).where(and(eq(compTimeEntriesTable.id, c.entryId), isNull(compTimeEntriesTable.settledAt)));
    }
  }
}

// 依員工與參數計算完整薪資明細（可重用於單筆與批次）
async function computeSalarySlip(emp: EmployeeRow, params: { year: number; month: number; overtimePay?: number; otherAllowances?: number; attendanceDeduction?: number; bonus?: number; skipPayouts?: boolean }, shared?: { settings: PayrollSettingsRow; bracketLookup: Awaited<ReturnType<typeof loadBracketLookup>> }) {
  const { year, month, overtimePay = 0, otherAllowances = 0, attendanceDeduction = 0, bonus = 0 } = params;
  const baseSalary = positiveBaseSalary(emp.salary);
  const safeOvertimePay = finitePayrollAmount(overtimePay, "overtimePay");
  const safeOtherAllowances = finitePayrollAmount(otherAllowances, "otherAllowances");
  const safeAttendanceDeduction = finitePayrollAmount(attendanceDeduction, "attendanceDeduction");
  const safeBonus = finitePayrollAmount(bonus, "bonus");

  const [components, settings, bracketLookup, earlierSlips, payouts] = await Promise.all([
    loadEmployeeComponents(emp.id),
    shared?.settings ?? getSettings(),
    shared?.bracketLookup ?? loadBracketLookup(),
    // 今年這個月以前已經發過的獎金（補充保費要看全年累計）
    db.select({ bonus: salarySlipsTable.bonus }).from(salarySlipsTable).where(and(
      eq(salarySlipsTable.employeeId, emp.id), eq(salarySlipsTable.year, year), lt(salarySlipsTable.month, month),
    )),
    params.skipPayouts ? Promise.resolve(null) : pendingPayouts(emp, year, month),
  ]);

  const calc = computeSlipAmounts({
    year, month, baseSalary, components,
    manualAllowance: safeOtherAllowances, overtimePay: Math.round(safeOvertimePay),
    attendanceDeduction: safeAttendanceDeduction, bonus: safeBonus,
    annualLeavePayout: payouts?.annualAmount ?? 0, compTimePayout: payouts?.compAmount ?? 0,
    joinDate: emp.dateOfJoining, leaveDate: emp.resignationDate,
    declared: { labor: emp.laborInsuredSalary, health: emp.healthInsuredSalary, pension: emp.pensionInsuredSalary },
    bracketLookup,
    dependents: emp.healthInsuranceDependents || 0,
    pensionSelfRatePercent: emp.pensionSelfRate || 0,
    occupationalRatePercent: settings.occupationalAccidentRate != null ? Number(settings.occupationalAccidentRate) : null,
    bonusBeforeThisYear: earlierSlips.reduce((sum, r) => sum + (Number(r.bonus) || 0), 0),
    manualWithholding: emp.incomeTaxWithholding,
  });
  const notes = calc.calcDetails.notes as string[];
  for (const a of payouts?.annual ?? []) {
    notes.push(`特休折發工資：${a.periodStart} ~ ${a.periodEnd} 未休 ${a.unusedDays} 天 × 一日工資 ${a.dailyWage.toLocaleString("en-US")} 元（本薪加經常性津貼 ÷ 30）= ${a.amount.toLocaleString("en-US")} 元`);
  }
  for (const c of payouts?.comp ?? []) {
    notes.push(`補休折發工資：${c.workDate} 加班換的補休${c.reason === "expired" ? `已於 ${c.expiresOn} 到期` : "因離職結算"}，剩 ${Math.round((c.minutes / 60) * 100) / 100} 小時，依加班當天的標準發給 ${c.amount.toLocaleString("en-US")} 元`);
  }
  calc.calcDetails.payouts = {
    annual: (payouts?.annual ?? []).map(a => ({ grantId: a.grantId, days: a.unusedDays, amount: a.amount })),
    comp: (payouts?.comp ?? []).map(c => ({ entryId: c.entryId, minutes: c.minutes, amount: c.amount })),
  };

  return {
    employeeId: emp.id,
    employeeName: `${emp.firstName}${emp.lastName}`,
    ...calc,
    // 提醒事項另外放一份在最外層，畫面好讀
    warnings: calc.calcDetails.warnings as string[],
    notes,
    payouts,
  };
}

/** 存進資料庫的欄位（去掉只給畫面看的東西） */
function slipRowValues(calc: Awaited<ReturnType<typeof computeSalarySlip>>) {
  const { employeeName: _name, warnings: _warnings, notes: _notes, payouts: _payouts, employerCost: _cost, ...row } = calc;
  return row;
}

router.post("/salary-slips/calculate", async (req, res): Promise<void> => {
  const { employeeId, year, month, overtimePay = 0, otherAllowances = 0, attendanceDeduction = 0, bonus = 0 } = req.body;
  const identityError = validatePayrollIdentity(employeeId, year, month);
  if (identityError) { res.status(400).json({ error: identityError }); return; }
  let amounts: { overtimePay: number; otherAllowances: number; attendanceDeduction: number; bonus: number };
  try {
    amounts = {
      overtimePay: finitePayrollAmount(overtimePay, "overtimePay"),
      otherAllowances: finitePayrollAmount(otherAllowances, "otherAllowances"),
      attendanceDeduction: finitePayrollAmount(attendanceDeduction, "attendanceDeduction"),
      bonus: finitePayrollAmount(bonus, "bonus"),
    };
  } catch (err: any) {
    res.status(400).json({ error: err.message }); return;
  }

  const [emp] = await db.select().from(employeesTable).where(eq(employeesTable.id, Number(employeeId)));
  if (!emp) { res.status(404).json({ error: "employee not found" }); return; }

  try {
    const { payouts: _payouts, ...calc } = await computeSalarySlip(emp, { year: Number(year), month: Number(month), ...amounts, skipPayouts: Boolean(req.body.skipPayouts) });
    res.json(calc);
  } catch (err: any) {
    res.status(400).json({ error: err.message }); return;
  }
});

// ---- 批次產生：為所有在職員工套用出勤資料並產生草稿薪資單 ----
router.post("/salary-slips/batch-generate", async (req, res): Promise<void> => {
  const year = Number(req.body.year);
  const month = Number(req.body.month);
  const dryRun = Boolean(req.body.dryRun);
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    res.status(400).json({ error: "year、month 格式不正確" }); return;
  }
  // 預覽不用選專案；真的要產生薪資單時才要求
  if (!dryRun && isMissingProject(req.body.projectId)) { res.status(400).json({ error: PROJECT_REQUIRED_MESSAGE }); return; }
  const batchProjectId = dryRun ? null : Number(req.body.projectId);

  const monthStart = `${year}-${String(month).padStart(2, "0")}-01`;
  const monthEnd = addDays(`${month === 12 ? year + 1 : year}-${String(month === 12 ? 1 : month + 1).padStart(2, "0")}-01`, -1);
  const [settings, bracketLookup, allEmployees, existingSlips] = await Promise.all([
    getSettings(),
    loadBracketLookup(),
    db.select().from(employeesTable),
    db.select({ employeeId: salarySlipsTable.employeeId }).from(salarySlipsTable).where(and(
      eq(salarySlipsTable.year, year),
      eq(salarySlipsTable.month, month),
    )),
  ]);
  const existingSet = new Set(existingSlips.map(r => r.employeeId));
  // 在職的，加上這個月才離職的（離職當月要結算破月薪資）；這個月還沒到職的不算
  const activeEmployees = allEmployees.filter(e =>
    (e.status === "Active" || (e.resignationDate && e.resignationDate >= monthStart)) && e.dateOfJoining <= monthEnd);

  type BatchItem = {
    employeeId: number;
    employeeName: string;
    status: "preview" | "created" | "skipped" | "failed";
    reason?: string;
    overtimePay?: number;
    attendanceDeduction?: number;
    grossSalary?: number;
    netSalary?: number;
    slipId?: number;
    /** 提醒事項（超時、低於最低工資、還沒設定費率…），不會擋下產生 */
    warnings?: string[];
    notes?: string[];
  };
  const results: BatchItem[] = [];

  for (const emp of activeEmployees) {
    const employeeName = `${emp.firstName}${emp.lastName}`;
    if (existingSet.has(emp.id)) {
      results.push({ employeeId: emp.id, employeeName, status: "skipped", reason: `${year} 年 ${month} 月已有薪資單` });
      continue;
    }
    try {
      const basis = await computeAttendanceBasis(emp, year, month, settings);
      const calc = await computeSalarySlip(emp, {
        year, month,
        overtimePay: basis.overtime.suggestedOvertimePay,
        otherAllowances: 0,
        attendanceDeduction: basis.deductions.suggestedAttendanceDeduction,
        // 已經用別的方式發過特休／補休折發工資時，可以選擇這次不要自動列入
        skipPayouts: Boolean(req.body.skipPayouts),
      }, { settings, bracketLookup });
      const warnings = [...basis.warnings, ...calc.warnings];
      (calc.calcDetails as Record<string, unknown>).warnings = warnings;
      (calc.calcDetails as Record<string, unknown>).overtime = basis.overtime;
      if (dryRun) {
        results.push({
          employeeId: emp.id, employeeName, status: "preview",
          overtimePay: calc.overtimePay, attendanceDeduction: calc.attendanceDeduction,
          grossSalary: calc.grossSalary, netSalary: calc.netSalary, warnings, notes: calc.notes,
        });
      } else {
        const row = await db.transaction(async (tx) => {
          const [created] = await tx.insert(salarySlipsTable).values({
            ...slipRowValues(calc),
            projectId: batchProjectId,
            attendanceSummary: basis.summary,
            status: "draft",
            note: null,
          } as any).returning();
          if (calc.payouts) await settlePayouts(tx, created.id, calc.payouts, { annual: true, comp: true });
          return created;
        });
        results.push({
          employeeId: emp.id, employeeName, status: "created", slipId: row.id,
          overtimePay: calc.overtimePay, attendanceDeduction: calc.attendanceDeduction,
          grossSalary: calc.grossSalary, netSalary: calc.netSalary, warnings, notes: calc.notes,
        });
      }
    } catch (err: any) {
      results.push({ employeeId: emp.id, employeeName, status: "failed", reason: err.message || "計算失敗" });
    }
  }

  const counts = {
    total: activeEmployees.length,
    success: results.filter(r => r.status === "created" || r.status === "preview").length,
    skipped: results.filter(r => r.status === "skipped").length,
    failed: results.filter(r => r.status === "failed").length,
  };
  res.json({ year, month, dryRun, counts, results });
});

router.post("/salary-slips", async (req, res): Promise<void> => {
  const data = req.body;
  const identityError = validatePayrollIdentity(data.employeeId, data.year, data.month);
  if (identityError) { res.status(400).json({ error: identityError }); return; }
  if (isMissingProject(data.projectId)) { res.status(400).json({ error: PROJECT_REQUIRED_MESSAGE }); return; }
  data.projectId = Number(data.projectId);
  try {
    positiveBaseSalary(data.baseSalary);
    for (const field of ["overtimePay", "otherAllowances", "attendanceDeduction", "grossSalary", "totalDeductions", "netSalary"]) {
      finitePayrollAmount(data[field], field);
    }
    data.otherDeductions = finitePayrollAmount(data.otherDeductions ?? 0, "otherDeductions");
    data.components = Array.isArray(data.components) ? summarizeComponents(data.components).lines : null;
  } catch (err: any) {
    res.status(400).json({ error: err.message }); return;
  }
  const [employee] = await db.select().from(employeesTable)
    .where(eq(employeesTable.id, Number(data.employeeId))).limit(1);
  if (!employee) { res.status(404).json({ error: "employee not found" }); return; }
  // 同員工同年月不可重複
  const [dup] = await db.select({ id: salarySlipsTable.id }).from(salarySlipsTable).where(and(
    eq(salarySlipsTable.employeeId, Number(data.employeeId)),
    eq(salarySlipsTable.year, Number(data.year)),
    eq(salarySlipsTable.month, Number(data.month)),
  ));
  if (dup) { res.status(409).json({ error: `此員工 ${data.year} 年 ${data.month} 月已有薪資單` }); return; }
  // 只收薪資單本來就該有的欄位，而且一律從草稿開始。
  // 原本整包存進資料庫：可以直接送「已發放」的薪資單（不會入帳），或送對不起來的金額。
  const SLIP_NUMBER_FIELDS = [
    "baseSalary", "overtimePay", "otherAllowances", "otherDeductions", "attendanceDeduction", "grossSalary",
    "laborInsuranceBracket", "laborInsuranceEmployee", "laborInsuranceEmployer",
    "healthInsuranceBracket", "healthInsuranceDependents", "healthInsuranceEmployee", "healthInsuranceEmployer",
    "pensionBracket", "pensionEmployer", "pensionEmployeeSelfRate", "pensionEmployeeSelf", "totalDeductions", "netSalary",
    "bonus", "annualLeavePayout", "compTimePayout", "supplementaryPremiumEmployee", "incomeTaxWithheld",
    "occupationalInsuranceEmployer", "wageArrearsFundEmployer", "supplementaryPremiumEmployer",
  ] as const;
  const values: Record<string, unknown> = {
    employeeId: Number(data.employeeId), year: Number(data.year), month: Number(data.month), projectId: data.projectId,
    components: data.components, attendanceSummary: data.attendanceSummary ?? null,
    note: typeof data.note === "string" ? data.note.slice(0, 500) : null, status: "draft",
    calcDetails: data.calcDetails && typeof data.calcDetails === "object" && !Array.isArray(data.calcDetails) ? data.calcDetails : null,
  };
  for (const field of SLIP_NUMBER_FIELDS) {
    const amount = Number(data[field] ?? 0);
    if (!Number.isFinite(amount) || amount < 0) { res.status(400).json({ error: "薪資單金額不能是負數" }); return; }
    values[field] = Math.round(amount);
  }
  if (values.grossSalary as number - (values.totalDeductions as number) !== values.netSalary) {
    res.status(400).json({ error: "應發、扣款與實發金額對不起來，請重新計算" }); return;
  }
  // 薪資單上有特休／補休折發工資：金額要和系統現在算的一樣才收，存檔後把那幾筆標記為已結清
  const wantsAnnual = (values.annualLeavePayout as number) > 0, wantsComp = (values.compTimePayout as number) > 0;
  const payouts = wantsAnnual || wantsComp ? await pendingPayouts(employee, Number(data.year), Number(data.month)) : null;
  if (payouts && ((wantsAnnual && payouts.annualAmount !== values.annualLeavePayout) || (wantsComp && payouts.compAmount !== values.compTimePayout))) {
    res.status(400).json({ error: "特休或補休折發的金額和目前的餘額對不起來，請重新計算後再儲存" }); return;
  }
  const row = await db.transaction(async (tx) => {
    const [created] = await tx.insert(salarySlipsTable).values(values as typeof salarySlipsTable.$inferInsert).returning();
    if (payouts) await settlePayouts(tx, created.id, payouts, { annual: wantsAnnual, comp: wantsComp });
    return created;
  });
  res.status(201).json(row);
});

const SLIP_TRANSITIONS: Record<string, string[]> = {
  draft: ["confirmed"],
  confirmed: ["paid", "draft"],
  paid: [],
};

router.put("/salary-slips/:id/status", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "薪資單 ID 無效" }); return; }
  const { status } = req.body;
  const [existing] = await db.select().from(salarySlipsTable).where(eq(salarySlipsTable.id, id));
  if (!existing) { res.status(404).json({ error: "not found" }); return; }
  const allowed = SLIP_TRANSITIONS[String(existing.status).toLowerCase()] || [];
  if (!allowed.includes(String(status).toLowerCase())) {
    res.status(400).json({ error: `薪資單無法從「${existing.status}」轉換為「${status}」` }); return;
  }

  try {
    const row = await db.transaction(async (tx) => {
      const [updated] = await tx.update(salarySlipsTable).set({ status }).where(eq(salarySlipsTable.id, id)).returning();
      // 發放時自動產生薪資分錄
      if (String(status).toLowerCase() === "paid") {
        const payDate = todayTaipei();
        await assertPeriodOpen(tx, payDate, "發放薪資");
        const amounts = payrollJournalAmounts({
          grossSalary: Number(updated.grossSalary) || 0,
          totalDeductions: Number(updated.totalDeductions) || 0,
          attendanceDeduction: Number(updated.attendanceDeduction) || 0,
          netSalary: Number(updated.netSalary) || 0,
          // 雇主負擔：勞保、健保、勞退，加上職災保險、工資墊償基金、二代健保補充保費（舊薪資單這三項是 0）
          employerCost: (Number(updated.laborInsuranceEmployer) || 0) + (Number(updated.healthInsuranceEmployer) || 0) + (Number(updated.pensionEmployer) || 0)
            + (Number(updated.occupationalInsuranceEmployer) || 0) + (Number(updated.wageArrearsFundEmployer) || 0) + (Number(updated.supplementaryPremiumEmployer) || 0),
        });
        if (!amounts.balanced) throw new Error("薪資單的應發、扣款與實發金額對不起來，請重新計算後再發放");
        const cashAccount = await cashLineAccount(tx, req.body?.cashAccountId);
        const [emp] = await tx.select({ departmentId: employeesTable.departmentId, name: sql<string>`${employeesTable.firstName} || ${employeesTable.lastName}` }).from(employeesTable).where(eq(employeesTable.id, updated.employeeId));
        // 銀行另外扣的手續費（公司負擔）
        const bankFee = parseBankFee(req.body?.bankFee);
        const totalDebit = amounts.salaryExpense + amounts.employerCost + bankFee;
        // 摘要跟 Ecount 一樣：「員工｜2026年10月份薪資」
        const period = `${updated.year}年${updated.month}月份薪資`;
        const t = (what: string) => partyLineText(emp?.name, `${period} ${what}`, period);
        const salaryLines = await resolveJournalLinesStrict(tx, [
          { accountName: "薪資費用", debit: amounts.salaryExpense, credit: 0, description: t("薪資（已扣出勤與請假）") },
          { accountName: "勞健保/退休金費用（雇主）", debit: amounts.employerCost, credit: 0, description: t("雇主負擔") },
          { accountName: "代扣款項", debit: 0, credit: amounts.withheld, description: t("員工自付勞健保/自提/代扣稅款") },
          { accountName: "應付勞健保/退休金", debit: 0, credit: amounts.employerCost, description: t("雇主應付") },
          { ...cashAccount, debit: 0, credit: amounts.net, description: t("實發") },
          ...bankFeeLines(cashAccount, bankFee, period),
        ].filter(line => line.debit !== 0 || line.credit !== 0));
        await tx.insert(journalEntriesTable).values({
          entryNumber: `JE-SAL-${updated.year}${String(updated.month).padStart(2, "0")}-${updated.id}`,
          entryDate: payDate,
          description: emp?.name ? `${period}-${emp.name}` : period,
          totalDebit: String(totalDebit),
          totalCredit: String(totalDebit),
          status: "Posted",
          lines: salaryLines,
          // 薪資是費用，要歸到專案與部門，專案損益才看得到人事成本
          projectId: updated.projectId ?? null,
          departmentId: emp?.departmentId ?? null,
        });
      }
      return updated;
    });
    res.json(row);
  } catch (err: any) {
    res.status(400).json({ error: err.message || "更新失敗" });
  }
});

router.delete("/salary-slips/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "薪資單 ID 無效" }); return; }
  const [existing] = await db.select({ status: salarySlipsTable.status }).from(salarySlipsTable).where(eq(salarySlipsTable.id, id));
  if (!existing) { res.status(404).json({ error: "not found" }); return; }
  if (String(existing.status).toLowerCase() === "paid") {
    res.status(400).json({ error: "已發放的薪資單已入帳，不可刪除" }); return;
  }
  try {
    assertDeletableDraft("薪資單", existing.status, "退回草稿");
  } catch (err: any) {
    res.status(400).json({ error: err.message }); return;
  }
  await db.transaction(async (tx) => {
    // 這張薪資單折發的特休、補休還原成未結清，之後重新產生薪資單時會再算一次
    await tx.update(leaveGrantsTable).set({ settledAt: null, settledDays: null, settledAmount: null, settledNote: null, settledSlipId: null })
      .where(eq(leaveGrantsTable.settledSlipId, id));
    await tx.update(compTimeEntriesTable).set({ settledAt: null, settledMinutes: null, settledAmount: null, settledSlipId: null })
      .where(eq(compTimeEntriesTable.settledSlipId, id));
    await tx.delete(salarySlipsTable).where(eq(salarySlipsTable.id, id));
  });
  res.status(204).end();
});

export default router;
