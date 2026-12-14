/**
 * 薪資法規計算（純計算，不碰資料庫，方便測試）。
 * 依據：勞動基準法第 21、24、30、32、32-1、36、39、40 條與施行細則第 22-2 條、
 * 勞工保險條例、就業保險法、全民健康保險法、勞工退休金條例、勞工職業災害保險及保護法、所得稅法扣繳辦法。
 */
import { addDays, addMonths, isDateString } from "./hr-rules";
import { summarizeComponents, type ComponentLine } from "./salary-components";

// =====================================================================================
// 法定數字（每年公告後更新這一區；查不到當年度的數字時沿用最近一年並在薪資單上提醒）
// =====================================================================================

/**
 * 最低工資（每月／每小時）。
 * 來源：勞動部 https://www.mol.gov.tw/1607/1632/1640/84947/ （115 年：29,500／196，114 年：28,590／190）
 *       勞動部 https://www.mol.gov.tw/1607/1632/1633/99195/ （116 年審議會決定：30,900／205，116-01-01 起）
 * 查核日：2026-12-06
 */
export const MINIMUM_WAGE: Record<number, { monthly: number; hourly: number }> = {
  2025: { monthly: 28590, hourly: 190 },
  2026: { monthly: 29500, hourly: 196 },
  2027: { monthly: 30900, hourly: 205 },
};

export interface PayrollRates {
  /** 勞保普通事故保險費率（不含就業保險） */
  laborOrdinaryRate: number;
  /** 就業保險費率 */
  employmentRate: number;
  laborEmployeeShare: number;
  laborEmployerShare: number;
  healthRate: number;
  healthEmployeeShare: number;
  healthEmployerShare: number;
  /** 雇主健保費要乘上（1 + 平均眷口數） */
  healthAvgDependents: number;
  /** 員工自付的健保眷屬最多算幾口 */
  healthMaxDependents: number;
  /** 二代健保補充保費費率 */
  supplementaryRate: number;
  /** 獎金累計超過「當月投保金額 × 幾倍」的部分才收補充保費 */
  supplementaryBonusMultiple: number;
  /** 補充保費單次給付的計費上限 */
  supplementarySingleCap: number;
  /** 勞退雇主提繳率（法定最低） */
  pensionEmployerRate: number;
  /** 積欠工資墊償基金提繳率 */
  wageArrearsFundRate: number;
  /** 薪資所得扣繳稅額表「無配偶及受扶養親屬」的起扣標準（月薪資達這個數字才要扣繳） */
  withholdingThreshold: number;
  /** 非每月固定給付（獎金）達起扣標準時的扣繳率 */
  bonusWithholdingRate: number;
}

/**
 * 各年度的保險費率與扣繳標準。
 * 2026（民國 115 年）：
 * - 勞保普通事故 11.5%＋就業保險 1%，員工 20%、雇主 70%：勞保局 115-01-01 生效的保險費分擔表（已查核）
 * - 健保 5.17%，員工 30%、雇主 60%：健保署（費率自 110 年起未調整；已查核）
 * - 平均眷口數 0.56：沿用系統原本的數字（115 年公告值），這次沒有重新查到官方頁面
 * - 補充保費 2.11%、獎金 4 倍、單次上限 1,000 萬：健保署 https://www.nhi.gov.tw/ch/cp-4516-74b0f-2613-1.html （已查核）
 * - 勞退 6%：勞工退休金條例第 14 條
 * - 工資墊償基金 萬分之 2.5：勞保局 https://www.bli.gov.tw/0007337.html （已查核）
 * - 扣繳起扣標準 90,501 元、獎金達標扣 5%：財政部稅務入口網
 *   https://www.etax.nat.gov.tw/etwmain/tax-info/understanding/tax-q-and-a/national/individual-income-tax/withheld-rule/rule/NM11BZY （已查核）
 * 職災保險費率依行業別不同，不放在這裡，請到薪資設定填公司繳款單上的費率。
 * 查核日：2026-12-06
 */
export const PAYROLL_RATES: Record<number, PayrollRates> = {
  2026: {
    laborOrdinaryRate: 0.115,
    employmentRate: 0.01,
    laborEmployeeShare: 0.20,
    laborEmployerShare: 0.70,
    healthRate: 0.0517,
    healthEmployeeShare: 0.30,
    healthEmployerShare: 0.60,
    healthAvgDependents: 0.56,
    healthMaxDependents: 3,
    supplementaryRate: 0.0211,
    supplementaryBonusMultiple: 4,
    supplementarySingleCap: 10_000_000,
    pensionEmployerRate: 0.06,
    wageArrearsFundRate: 0.00025,
    withholdingThreshold: 90501,
    bonusWithholdingRate: 0.05,
  },
};

/** 勞基法第 32 條：每天正常工時加延長工時不得超過 12 小時；延長工時一個月不得超過 46 小時 */
export const MAX_DAILY_WORK_HOURS = 12;
export const MAX_MONTHLY_OVERTIME_HOURS = 46;
/** 一天的正常工時（小時）；請假換算、假日出勤 8 小時內都用這個 */
export const REGULAR_DAY_HOURS = 8;
/** 加班費倍率的法定下限（平日前 2 小時 1 又 1/3、之後 1 又 2/3） */
export const LEGAL_OT_RATE1 = 4 / 3;
export const LEGAL_OT_RATE2 = 5 / 3;

function latestAtOrBefore<T>(table: Record<number, T>, year: number): { year: number; value: T } {
  const years = Object.keys(table).map(Number).sort((a, b) => a - b);
  const usable = years.filter(y => y <= year);
  const picked = usable.length > 0 ? usable[usable.length - 1] : years[0];
  return { year: picked, value: table[picked] };
}

/** 取某一年適用的法定數字；沒有當年度資料時沿用最近一年，並回傳要顯示在薪資單上的提醒 */
export function legalFigures(year: number): { rates: PayrollRates; minimumWage: { monthly: number; hourly: number }; notes: string[] } {
  const rates = latestAtOrBefore(PAYROLL_RATES, year);
  const wage = latestAtOrBefore(MINIMUM_WAGE, year);
  const notes: string[] = [];
  if (rates.year !== year) notes.push(`系統還沒有 ${year} 年的勞健保費率與扣繳標準，暫時用 ${rates.year} 年的數字計算，請確認後再發放`);
  if (wage.year !== year) notes.push(`系統還沒有 ${year} 年的最低工資，暫時用 ${wage.year} 年的數字檢查`);
  return { rates: rates.value, minimumWage: wage.value, notes };
}

// =====================================================================================
// 日別：平日、休息日、例假、國定假日
// =====================================================================================

export type DayType = "workday" | "restDay" | "regularLeave" | "holiday";

export const DAY_TYPE_LABELS: Record<DayType, string> = {
  workday: "平日", restDay: "休息日", regularLeave: "例假", holiday: "國定假日",
};

/**
 * 每週的休息日與例假是星期幾（0 = 星期日 … 6 = 星期六）。
 * 目前全公司固定：星期六休息日、星期日例假。之後要依班表或個人設定，改這裡的來源就好。
 */
export interface WeekPattern { restDay: number; regularLeave: number }
export const DEFAULT_WEEK_PATTERN: WeekPattern = { restDay: 6, regularLeave: 0 };

/**
 * 判斷某一天的日別。
 * 星期六、日先看每週的休息日／例假；其餘日子在行事曆的假日清單裡就是國定假日（含補假）。
 */
export function dayTypeOf(date: string, holidays: ReadonlySet<string> = new Set(), pattern: WeekPattern = DEFAULT_WEEK_PATTERN): DayType {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (weekday === pattern.regularLeave) return "regularLeave";
  if (weekday === pattern.restDay) return "restDay";
  return holidays.has(date) ? "holiday" : "workday";
}

// =====================================================================================
// 加班費（勞基法第 24、39、40 條）
// =====================================================================================

/** 平日每小時工資額 =（本薪＋經常性給與的津貼）÷ 240 */
export function hourlyWageBase(baseSalary: number, regularAllowances: number, divisor = 240): number {
  const d = divisor > 0 ? divisor : 240;
  return (Math.max(0, baseSalary) + Math.max(0, regularAllowances)) / d;
}

export interface OvertimeRates { rate1: number; rate2: number }

/** 設定的倍率低於法定下限時用法定下限（1.34／1.67 這種較高的設定照用） */
export function effectiveOvertimeRates(rate1?: number, rate2?: number): OvertimeRates {
  return {
    rate1: Math.max(Number(rate1) || 0, LEGAL_OT_RATE1),
    rate2: Math.max(Number(rate2) || 0, LEGAL_OT_RATE2),
  };
}

/** 把打卡紀錄的「小時」換回分鐘（紀錄存到小數 2 位，四捨五入後就是原本的分鐘數） */
export function hoursToMinutes(hours: unknown): number {
  const n = Number(hours);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 60) : 0;
}

/**
 * 一天之中「可以換補休、要算延長工時」的分鐘數：
 * 平日 = 超過班別工時的部分；休息日 = 全部出勤時間；國定假日／例假 = 超過 8 小時的部分。
 */
export function overtimeNatureMinutes(dayType: DayType, workedMinutes: number, shiftOvertimeMinutes: number): number {
  if (dayType === "workday") return Math.max(0, shiftOvertimeMinutes);
  if (dayType === "restDay") return Math.max(0, workedMinutes);
  return Math.max(0, workedMinutes - REGULAR_DAY_HOURS * 60);
}

export interface TierSegment { minutes: number; rate: number }

/**
 * 延長工時的分段：
 * 平日（以及國定假日／例假超過 8 小時的部分）：前 2 小時 rate1，之後 rate2。
 * 休息日：前 2 小時 rate1，第 3–8 小時 rate2，第 9 小時起 rate2 + 1（2 又 2/3）。
 */
export function overtimeTiers(dayType: DayType, minutes: number, rates: OvertimeRates): TierSegment[] {
  const steps: Array<[number, number]> = dayType === "restDay"
    ? [[120, rates.rate1], [360, rates.rate2], [Infinity, rates.rate2 + 1]]
    : [[120, rates.rate1], [Infinity, rates.rate2]];
  const out: TierSegment[] = [];
  let left = Math.max(0, minutes);
  for (const [size, rate] of steps) {
    if (left <= 0) break;
    const used = Math.min(left, size);
    out.push({ minutes: used, rate });
    left -= used;
  }
  return out;
}

/** 前 minutes 分鐘延長工時的加班費（未四捨五入） */
export function overtimeTierPay(dayType: DayType, minutes: number, hourlyWage: number, rates: OvertimeRates): number {
  return overtimeTiers(dayType, minutes, rates).reduce((sum, s) => sum + (s.minutes / 60) * hourlyWage * s.rate, 0);
}

export interface OvertimeRecordInput {
  date: string;
  /** 當天實際出勤分鐘數（已扣休息時間） */
  workedMinutes: number;
  /** 超過班別工時的分鐘數（打卡時算好的） */
  overtimeMinutes: number;
  /** pay = 領加班費；comp = 換補休 */
  choice?: string | null;
}

export interface OvertimeDayLine {
  date: string;
  dayType: DayType;
  workedMinutes: number;
  /** 算延長工時的分鐘數 */
  overtimeMinutes: number;
  segments: TierSegment[];
  /** 這一天的加班費（換補休時是 0） */
  pay: number;
  /** 國定假日／例假出勤加發的一日工資 */
  holidayPay: number;
  comp: boolean;
}

export interface MonthlyOvertime {
  lines: OvertimeDayLine[];
  /** 延長工時加班費（平日加班＋休息日＋假日超過 8 小時），已四捨五入 */
  overtimePay: number;
  /** 國定假日／例假出勤加發的工資，已四捨五入 */
  holidayPay: number;
  /** 兩者合計 */
  totalPay: number;
  /** 各倍率的小時數（顯示用） */
  hoursByRate: Array<{ rate: number; hours: number }>;
  /** 換成補休的分鐘數 */
  compMinutes: number;
  /** 計入每月 46 小時上限的延長工時分鐘數（含換補休的） */
  monthlyOvertimeMinutes: number;
  warnings: string[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const hoursText = (minutes: number) => `${round2(minutes / 60)} 小時`;

/**
 * 算一個月的加班費。
 * - 平日：超過班別工時的部分，前 2 小時 ×rate1、之後 ×rate2
 * - 休息日：出勤時間全部算，前 2 小時 ×rate1、第 3–8 小時 ×rate2、第 9 小時起 ×(rate2+1)
 * - 國定假日／例假：有出勤就加發一日工資（8 小時內），超過 8 小時的部分照平日延長工時算
 * - 選擇換補休的那一天不發延長工時的加班費（假日加發的一日工資照發）
 * 加班時間照實際分鐘數算，不捨去。
 */
export function computeMonthlyOvertime(input: {
  records: OvertimeRecordInput[];
  holidays?: ReadonlySet<string>;
  hourlyWage: number;
  /** 一日工資 =（本薪＋經常性給與）÷ 30 */
  dailyWage: number;
  rates: OvertimeRates;
  pattern?: WeekPattern;
}): MonthlyOvertime {
  const lines: OvertimeDayLine[] = [];
  const byRate = new Map<number, number>();
  const warnings: string[] = [];
  let overtimeRaw = 0, holidayRaw = 0, compMinutes = 0, monthlyOvertimeMinutes = 0;

  for (const r of [...input.records].sort((a, b) => a.date.localeCompare(b.date))) {
    const workedMinutes = Math.max(0, Math.round(r.workedMinutes));
    const dayType = dayTypeOf(r.date, input.holidays, input.pattern);
    const otMinutes = overtimeNatureMinutes(dayType, workedMinutes, Math.round(r.overtimeMinutes));
    const offDay = dayType === "holiday" || dayType === "regularLeave";
    if (workedMinutes > MAX_DAILY_WORK_HOURS * 60) {
      warnings.push(`${r.date} 出勤 ${hoursText(workedMinutes)}，超過一天 ${MAX_DAILY_WORK_HOURS} 小時的上限`);
    }
    if (dayType === "regularLeave" && workedMinutes > 0) {
      warnings.push(`${r.date} 是例假卻有出勤：例假只有天災、事變或突發事件才能出勤，除加發工資外還要另外補假`);
    }
    if (otMinutes <= 0 && !(offDay && workedMinutes > 0)) continue;

    const comp = r.choice === "comp" && otMinutes > 0;
    const tierType: DayType = dayType === "restDay" ? "restDay" : "workday";
    const segments = overtimeTiers(tierType, otMinutes, input.rates);
    const pay = comp ? 0 : overtimeTierPay(tierType, otMinutes, input.hourlyWage, input.rates);
    const holidayPay = offDay && workedMinutes > 0 ? input.dailyWage : 0;
    overtimeRaw += pay;
    holidayRaw += holidayPay;
    monthlyOvertimeMinutes += otMinutes;
    if (comp) compMinutes += otMinutes;
    else for (const s of segments) byRate.set(s.rate, (byRate.get(s.rate) || 0) + s.minutes);
    lines.push({ date: r.date, dayType, workedMinutes, overtimeMinutes: otMinutes, segments, pay: round2(pay), holidayPay: round2(holidayPay), comp });
  }

  if (monthlyOvertimeMinutes > MAX_MONTHLY_OVERTIME_HOURS * 60) {
    warnings.push(`本月延長工時合計 ${hoursText(monthlyOvertimeMinutes)}，超過一個月 ${MAX_MONTHLY_OVERTIME_HOURS} 小時的上限`);
  }
  const overtimePay = Math.round(overtimeRaw);
  const holidayPay = Math.round(holidayRaw);
  return {
    lines, overtimePay, holidayPay, totalPay: overtimePay + holidayPay,
    hoursByRate: [...byRate.entries()].sort((a, b) => a[0] - b[0]).map(([rate, minutes]) => ({ rate: round2(rate), hours: round2(minutes / 60) })),
    compMinutes, monthlyOvertimeMinutes, warnings,
  };
}

// =====================================================================================
// 最低工資檢查（勞基法第 21 條）
// =====================================================================================

/** 月薪制：本薪＋經常性給與低於每月最低工資就提醒；時薪制：時薪低於每小時最低工資就提醒 */
export function minimumWageWarnings(input: { year: number; monthlyWage?: number | null; hourlyWage?: number | null }): string[] {
  const { minimumWage } = legalFigures(input.year);
  const out: string[] = [];
  if (input.monthlyWage != null && input.monthlyWage < minimumWage.monthly) {
    out.push(`月薪 ${Math.round(input.monthlyWage).toLocaleString("en-US")} 元（本薪＋經常性津貼）低於 ${input.year} 年每月最低工資 ${minimumWage.monthly.toLocaleString("en-US")} 元`);
  }
  if (input.hourlyWage != null && input.hourlyWage < minimumWage.hourly) {
    out.push(`時薪 ${round2(input.hourlyWage)} 元低於 ${input.year} 年每小時最低工資 ${minimumWage.hourly} 元`);
  }
  return out;
}

// =====================================================================================
// 破月：到職、離職當月的薪資與保費
// =====================================================================================

export interface ServicePeriod {
  daysInMonth: number;
  /** 當月在職的日曆天數 */
  serviceDays: number;
  from: string | null;
  to: string | null;
  /** 整個月都在職 */
  fullMonth: boolean;
  /** 勞保、就保、職災、勞退的計費天數（每月以 30 天計） */
  insuranceDays: number;
  /** 健保這個月要不要收（月底還在職才收，收整個月） */
  healthCharged: boolean;
}

/**
 * 算某個月的在職期間。離職日當天還算在職。
 * 勞保按日計費：每月一律以 30 天計，到職日、離職日是 31 日的當成 30 日，月底離職的算到 30 日。
 * 健保按月計費：月底那一天還在職就收整個月，月中離職當月不收。
 */
export function servicePeriod(input: { year: number; month: number; joinDate?: string | null; leaveDate?: string | null }): ServicePeriod {
  const mm = String(input.month).padStart(2, "0");
  const monthStart = `${input.year}-${mm}-01`;
  const monthEnd = addDays(addMonths(monthStart, 1), -1);
  const daysInMonth = Number(monthEnd.slice(8, 10));
  const join = input.joinDate && isDateString(input.joinDate) ? input.joinDate : null;
  const leave = input.leaveDate && isDateString(input.leaveDate) ? input.leaveDate : null;
  const from = join && join > monthStart ? join : monthStart;
  const to = leave && leave < monthEnd ? leave : monthEnd;
  if (from > to) {
    return { daysInMonth, serviceDays: 0, from: null, to: null, fullMonth: false, insuranceDays: 0, healthCharged: false };
  }
  const fromDay = Number(from.slice(8, 10)), toDay = Number(to.slice(8, 10));
  const insFrom = Math.min(fromDay, 30);
  const insTo = to === monthEnd ? 30 : Math.min(toDay, 30);
  return {
    daysInMonth,
    serviceDays: toDay - fromDay + 1,
    from, to,
    fullMonth: from === monthStart && to === monthEnd,
    insuranceDays: Math.max(1, insTo - insFrom + 1),
    healthCharged: to === monthEnd,
  };
}

/** 破月薪資 = 金額 × 在職日曆天數 ÷ 當月天數（四捨五入到元） */
export function prorate(amount: number, period: Pick<ServicePeriod, "serviceDays" | "daysInMonth" | "fullMonth">): number {
  if (period.fullMonth) return Math.round(amount);
  return Math.round(amount * period.serviceDays / period.daysInMonth);
}

// =====================================================================================
// 勞保、健保、勞退、職災、墊償基金、補充保費
// =====================================================================================

export interface InsuranceInput {
  rates: PayrollRates;
  laborInsured: number;
  healthInsured: number;
  pensionInsured: number;
  /** 職災保險的投保薪資（上限比勞保高）；沒有就用勞保投保薪資 */
  occupationalInsured?: number;
  /** 健保眷屬人數 */
  dependents: number;
  /** 勞退自提比例（%） */
  pensionSelfRatePercent: number;
  /** 職災保險費率（%）；null = 還沒設定 */
  occupationalRatePercent: number | null;
  /** 勞保等按日計費的天數（整月 = 30） */
  insuranceDays: number;
  healthCharged: boolean;
}

export interface InsuranceResult {
  laborEmployee: number; laborEmployer: number;
  healthEmployee: number; healthEmployer: number;
  pensionEmployer: number; pensionSelf: number;
  occupationalEmployer: number;
  wageArrearsFund: number;
}

export function computeInsurance(input: InsuranceInput): InsuranceResult {
  const r = input.rates;
  const dayRatio = Math.min(30, Math.max(0, input.insuranceDays)) / 30;
  // 勞保費＝普通事故保險＋就業保險，官方表是兩項各自四捨五入後再相加（合併計算會差 1 元）
  const laborShare = (share: number) =>
    Math.round(input.laborInsured * r.laborOrdinaryRate * share * dayRatio) + Math.round(input.laborInsured * r.employmentRate * share * dayRatio);
  const dependents = Math.min(Math.max(0, input.dependents), r.healthMaxDependents);
  const occupationalRate = input.occupationalRatePercent != null && input.occupationalRatePercent > 0 ? input.occupationalRatePercent / 100 : 0;
  return {
    laborEmployee: laborShare(r.laborEmployeeShare),
    laborEmployer: laborShare(r.laborEmployerShare),
    healthEmployee: input.healthCharged ? Math.round(input.healthInsured * r.healthRate * r.healthEmployeeShare * (1 + dependents)) : 0,
    healthEmployer: input.healthCharged ? Math.round(input.healthInsured * r.healthRate * r.healthEmployerShare * (1 + r.healthAvgDependents)) : 0,
    pensionEmployer: Math.round(input.pensionInsured * r.pensionEmployerRate * dayRatio),
    pensionSelf: Math.round(input.pensionInsured * (Math.max(0, input.pensionSelfRatePercent) / 100) * dayRatio),
    occupationalEmployer: Math.round((input.occupationalInsured ?? input.laborInsured) * occupationalRate * dayRatio),
    wageArrearsFund: Math.round(input.laborInsured * r.wageArrearsFundRate * dayRatio),
  };
}

/**
 * 員工的獎金補充保費：全年累計獎金超過「當月投保金額 × 4」的部分才收，
 * 計費基礎 = min(這次獎金, 累計超過的金額)，單次上限 1,000 萬。
 */
export function bonusSupplementaryPremium(input: { bonus: number; bonusBeforeThisYear: number; healthInsured: number; rates: PayrollRates }): { base: number; premium: number } {
  const bonus = Math.max(0, input.bonus);
  if (bonus <= 0) return { base: 0, premium: 0 };
  const over = Math.max(0, input.bonusBeforeThisYear) + bonus - input.healthInsured * input.rates.supplementaryBonusMultiple;
  const base = Math.min(Math.max(0, Math.min(bonus, over)), input.rates.supplementarySingleCap);
  return { base, premium: Math.round(base * input.rates.supplementaryRate) };
}

/** 雇主的補充保費 =（當月支付的薪資總額 − 健保投保金額）× 費率；薪資沒有超過投保金額就是 0 */
export function employerSupplementaryPremium(input: { salaryPaid: number; healthInsured: number; rates: PayrollRates }): number {
  return Math.round(Math.max(0, input.salaryPaid - input.healthInsured) * input.rates.supplementaryRate);
}

/**
 * 薪資所得扣繳（簡化版）：
 * - 員工資料有填「每月扣繳稅額」就照扣
 * - 沒填、但月薪資達起扣標準：不自動扣，回傳提醒請人資查扣繳稅額表後填上
 * - 獎金（非每月固定給付）單次達起扣標準：扣 5%
 */
export function incomeTaxWithholding(input: { manualMonthlyAmount: number | null | undefined; monthlyPay: number; bonus: number; rates: PayrollRates }): { monthly: number; bonus: number; total: number; warning: string | null } {
  const manual = input.manualMonthlyAmount != null && Number.isFinite(Number(input.manualMonthlyAmount)) ? Math.max(0, Math.round(Number(input.manualMonthlyAmount))) : null;
  const bonusTax = input.bonus >= input.rates.withholdingThreshold ? Math.round(input.bonus * input.rates.bonusWithholdingRate) : 0;
  const monthly = manual ?? 0;
  const warning = manual === null && input.monthlyPay >= input.rates.withholdingThreshold
    ? `月薪資 ${Math.round(input.monthlyPay).toLocaleString("en-US")} 元已達扣繳起扣標準 ${input.rates.withholdingThreshold.toLocaleString("en-US")} 元，請查薪資所得扣繳稅額表後，在員工資料填上每月扣繳稅額`
    : null;
  return { monthly, bonus: bonusTax, total: monthly + bonusTax, warning };
}

// =====================================================================================
// 補休（勞基法第 32-1 條）
// =====================================================================================

/** 特休年度（週年制）的最後一天：下一個到職週年日的前一天 */
export function leaveYearEnd(joinDate: string, date: string): string {
  if (!isDateString(joinDate) || !isDateString(date) || date < joinDate) return `${date.slice(0, 4)}-12-31`;
  for (let i = 1; i < 100; i++) {
    const anniversary = addMonths(joinDate, i * 12);
    if (anniversary > date) return addDays(anniversary, -1);
  }
  return `${date.slice(0, 4)}-12-31`;
}

/**
 * 補休期限：加班日起算約定的月數（沒約定 = 到特休年度的最後一天），
 * 而且最晚不超過特休年度的最後一天（施行細則第 22-2 條）。
 */
export function compTimeExpiry(workDate: string, joinDate: string, expiryMonths?: number | null): string {
  const yearEnd = leaveYearEnd(joinDate, workDate);
  if (!expiryMonths || expiryMonths <= 0) return yearEnd;
  const agreed = addDays(addMonths(workDate, expiryMonths), -1);
  return agreed < yearEnd ? agreed : yearEnd;
}

export interface CompEntryLike {
  id: number; workDate: string; expiresOn: string; minutes: number;
  dayType: string; hourlyWage: number | string; rate1: number | string; rate2: number | string;
  settledAt?: unknown; settledMinutes?: number | null;
}

export interface CompUseLike { date: string; minutes: number }

/**
 * 把請過的補休依「加班發生的先後順序」扣到各筆補休時數上。
 * 一筆補休只能用在加班日之後、期限之前（含當天）。回傳每筆已用掉的分鐘數，以及扣不到的分鐘數。
 */
export function allocateCompTime(entries: CompEntryLike[], uses: CompUseLike[]): { used: Map<number, number>; unallocated: number } {
  const used = new Map<number, number>();
  const ordered = [...entries].sort((a, b) => a.workDate.localeCompare(b.workDate) || a.id - b.id);
  let unallocated = 0;
  for (const use of [...uses].sort((a, b) => a.date.localeCompare(b.date))) {
    let need = Math.max(0, Math.round(use.minutes));
    for (const e of ordered) {
      if (need <= 0) break;
      if (use.date < e.workDate || use.date > e.expiresOn) continue;
      // 已經折發工資的部分不能再拿來休
      const capacity = e.minutes - (e.settledAt ? Number(e.settledMinutes || 0) : 0);
      const free = capacity - (used.get(e.id) || 0);
      if (free <= 0) continue;
      const take = Math.min(free, need);
      used.set(e.id, (used.get(e.id) || 0) + take);
      need -= take;
    }
    unallocated += need;
  }
  return { used, unallocated };
}

/** 某一天還能請的補休分鐘數（還沒到期、還沒折發的） */
export function compTimeAvailable(entries: CompEntryLike[], uses: CompUseLike[], onDate: string): number {
  const { used } = allocateCompTime(entries, uses);
  return entries
    .filter(e => !e.settledAt && e.workDate <= onDate && e.expiresOn >= onDate)
    .reduce((sum, e) => sum + Math.max(0, e.minutes - (used.get(e.id) || 0)), 0);
}

/**
 * 沒休完的補休折發工資：依加班當天的計算標準。
 * 補休從當天最前面的加班時數開始扣，所以剩下的是後段（倍率較高）的時數。
 */
export function compTimePayoutAmount(entry: CompEntryLike, remainingMinutes: number): number {
  const remaining = Math.min(Math.max(0, Math.round(remainingMinutes)), entry.minutes);
  if (remaining <= 0) return 0;
  const tierType: DayType = entry.dayType === "restDay" ? "restDay" : "workday";
  const rates = { rate1: Number(entry.rate1), rate2: Number(entry.rate2) };
  const hourly = Number(entry.hourlyWage);
  return Math.round(overtimeTierPay(tierType, entry.minutes, hourly, rates) - overtimeTierPay(tierType, entry.minutes - remaining, hourly, rates));
}

export interface CompPayoutLine { entryId: number; workDate: string; expiresOn: string; minutes: number; amount: number; reason: "expired" | "resigned" }

/**
 * 找出要折發工資的補休：期限在 cutoff（含）以前到期的，或員工已在 cutoff 以前離職的全部。
 */
export function compTimePayouts(input: { entries: CompEntryLike[]; uses: CompUseLike[]; cutoff: string; resignationDate?: string | null }): CompPayoutLine[] {
  const { used } = allocateCompTime(input.entries, input.uses);
  const resigned = Boolean(input.resignationDate && isDateString(input.resignationDate) && input.resignationDate <= input.cutoff);
  const out: CompPayoutLine[] = [];
  for (const e of input.entries) {
    if (e.settledAt) continue;
    const expired = e.expiresOn <= input.cutoff;
    if (!expired && !resigned) continue;
    const remaining = e.minutes - (used.get(e.id) || 0);
    if (remaining <= 0) continue;
    out.push({ entryId: e.id, workDate: e.workDate, expiresOn: e.expiresOn, minutes: remaining, amount: compTimePayoutAmount(e, remaining), reason: expired ? "expired" : "resigned" });
  }
  return out.sort((a, b) => a.workDate.localeCompare(b.workDate));
}

// =====================================================================================
// 特休折發工資（勞基法第 38 條第 4 項、施行細則第 24-1 條）
// =====================================================================================

/** 一日工資 =（本薪＋經常性給與的津貼）÷ 30 */
export function dailyWageBase(baseSalary: number, regularAllowances: number): number {
  return (Math.max(0, baseSalary) + Math.max(0, regularAllowances)) / 30;
}

export function annualLeavePayoutAmount(unusedDays: number, baseSalary: number, regularAllowances: number): number {
  return Math.round(Math.max(0, unusedDays) * dailyWageBase(baseSalary, regularAllowances));
}

// =====================================================================================
// 薪資單：把上面的規則組起來
// =====================================================================================

export type BracketType = "labor" | "health" | "pension" | "occupational";

export interface SlipInput {
  year: number; month: number;
  /** 員工資料上的月薪（整月） */
  baseSalary: number;
  /** 薪資結構的固定項目（整月金額） */
  components: ComponentLine[];
  /** 這個月手動輸入的其他津貼（不做破月） */
  manualAllowance?: number;
  overtimePay?: number;
  attendanceDeduction?: number;
  /** 獎金（非經常性給與） */
  bonus?: number;
  annualLeavePayout?: number;
  compTimePayout?: number;
  joinDate?: string | null;
  leaveDate?: string | null;
  /** 員工資料上申報的投保薪資；沒填的用「本薪＋列入投保的固定津貼」查級距 */
  declared?: { labor?: number | null; health?: number | null; pension?: number | null };
  /** 查投保級距：回傳這個薪資對應的投保金額；沒有級距表時回傳 null */
  bracketLookup: (type: BracketType, wage: number) => number | null;
  dependents?: number;
  pensionSelfRatePercent?: number;
  occupationalRatePercent?: number | null;
  /** 今年在這個月以前已經發過的獎金合計（算補充保費用） */
  bonusBeforeThisYear?: number;
  /** 員工資料上的每月扣繳稅額 */
  manualWithholding?: number | null;
}

/** 算一張薪資單的所有金額（純計算）。這個月不在職會丟出錯誤。 */
export function computeSlipAmounts(input: SlipInput) {
  const legal = legalFigures(input.year);
  const rates = legal.rates;
  const warnings: string[] = [...legal.notes];
  const notes: string[] = [];
  const int = (n: unknown) => Math.max(0, Math.round(Number(n) || 0));

  const period = servicePeriod({ year: input.year, month: input.month, joinDate: input.joinDate, leaveDate: input.leaveDate });
  if (period.serviceDays <= 0) throw new Error(`${input.year} 年 ${input.month} 月不在職（還沒到職或已經離職），不需要薪資單`);

  const fullBase = int(input.baseSalary);
  const structure = summarizeComponents(input.components);
  // 破月：本薪與固定津貼按在職日曆天數比例；固定減項（福利金、借支扣回）照原金額
  const baseSalary = prorate(fullBase, period);
  const fixedLines: ComponentLine[] = structure.lines.map(l => l.kind === "earning" ? { ...l, amount: prorate(l.amount, period) } : l);
  const manualAllowance = int(input.manualAllowance);
  const componentLines: ComponentLine[] = [
    ...fixedLines.filter(l => l.amount > 0),
    ...(manualAllowance > 0 ? [{ componentId: null, name: "其他津貼", kind: "earning", amount: manualAllowance, insurable: true, regular: false }] : []),
  ];
  const fixedEarnings = fixedLines.filter(l => l.kind === "earning").reduce((s, l) => s + l.amount, 0);
  const otherAllowances = fixedEarnings + manualAllowance;
  const otherDeductions = structure.deductions;
  if (!period.fullMonth) {
    notes.push(`破月計薪：本薪與固定津貼 × 在職 ${period.serviceDays} 天 ÷ 當月 ${period.daysInMonth} 天（${period.from} ~ ${period.to}）`);
    notes.push(`勞保、就保、職災、勞退按 ${period.insuranceDays} 天計（每月以 30 天計）；健保${period.healthCharged ? "月底在職，收整個月" : "月底前離職，本月不收"}`);
  }

  const overtimePay = int(input.overtimePay);
  const bonus = int(input.bonus);
  const annualLeavePayout = int(input.annualLeavePayout);
  const compTimePayout = int(input.compTimePayout);
  const grossSalary = baseSalary + overtimePay + otherAllowances + bonus + annualLeavePayout + compTimePayout;

  // 投保薪資：有申報就用申報的；沒申報用「本薪＋列入投保的固定津貼」（整月）查級距，不再跟著每月加班費浮動
  const insuredWage = fullBase + structure.earnings - structure.nonInsurableEarnings;
  const pick = (type: BracketType, declared: number | null | undefined): { amount: number; declared: boolean } => {
    if (declared != null && Number(declared) > 0) return { amount: Math.round(Number(declared)), declared: true };
    return { amount: input.bracketLookup(type, insuredWage) ?? insuredWage, declared: false };
  };
  const labor = pick("labor", input.declared?.labor);
  const health = pick("health", input.declared?.health);
  const pension = pick("pension", input.declared?.pension);
  // 職災保險的級距上限比勞保高；沒有職災級距表時用勞保投保薪資
  const occupationalInsured = input.bracketLookup("occupational", insuredWage) ?? labor.amount;
  if (!labor.declared || !health.declared || !pension.declared) {
    notes.push(`投保薪資未在員工資料申報的項目，以本薪加列入投保的固定津貼 ${insuredWage.toLocaleString("en-US")} 元查級距`);
  }

  const dependents = int(input.dependents);
  const pensionSelfRatePercent = int(input.pensionSelfRatePercent);
  const occupationalRatePercent = input.occupationalRatePercent != null && Number(input.occupationalRatePercent) > 0 ? Number(input.occupationalRatePercent) : null;
  if (occupationalRatePercent === null) warnings.push("還沒設定職災保險費率（依行業別不同），這張薪資單沒有算職災保險費，請到薪資設定填公司繳款單上的費率");
  const insurance = computeInsurance({
    rates, laborInsured: labor.amount, healthInsured: health.amount, pensionInsured: pension.amount, occupationalInsured,
    dependents, pensionSelfRatePercent, occupationalRatePercent,
    insuranceDays: period.insuranceDays, healthCharged: period.healthCharged,
  });

  const attendanceDeduction = int(input.attendanceDeduction);
  const bonusPremium = bonusSupplementaryPremium({ bonus, bonusBeforeThisYear: int(input.bonusBeforeThisYear), healthInsured: health.amount, rates });
  if (bonusPremium.premium > 0) {
    notes.push(`獎金補充保費：今年累計獎金超過投保金額 ${rates.supplementaryBonusMultiple} 倍的部分 ${bonusPremium.base.toLocaleString("en-US")} 元 × ${(rates.supplementaryRate * 100).toFixed(2)}%`);
  }
  const salaryPaid = Math.max(0, grossSalary - attendanceDeduction);
  const supplementaryEmployer = employerSupplementaryPremium({ salaryPaid, healthInsured: period.healthCharged ? health.amount : 0, rates });
  const tax = incomeTaxWithholding({ manualMonthlyAmount: input.manualWithholding, monthlyPay: Math.max(0, salaryPaid - bonus), bonus, rates });
  if (tax.warning) warnings.push(tax.warning);
  if (tax.bonus > 0) notes.push(`獎金 ${bonus.toLocaleString("en-US")} 元達起扣標準，代扣 ${(rates.bonusWithholdingRate * 100).toFixed(0)}% 所得稅 ${tax.bonus.toLocaleString("en-US")} 元`);

  warnings.push(...minimumWageWarnings({ year: input.year, monthlyWage: fullBase + structure.regularEarnings }));

  const totalDeductions = insurance.laborEmployee + insurance.healthEmployee + insurance.pensionSelf
    + attendanceDeduction + otherDeductions + bonusPremium.premium + tax.total;
  const employerCost = insurance.laborEmployer + insurance.healthEmployer + insurance.pensionEmployer
    + insurance.occupationalEmployer + insurance.wageArrearsFund + supplementaryEmployer;

  return {
    year: input.year, month: input.month,
    baseSalary, overtimePay, otherAllowances, components: componentLines, otherDeductions,
    bonus, annualLeavePayout, compTimePayout,
    attendanceDeduction, grossSalary,
    laborInsuranceBracket: labor.amount, laborInsuranceEmployee: insurance.laborEmployee, laborInsuranceEmployer: insurance.laborEmployer,
    healthInsuranceBracket: health.amount, healthInsuranceDependents: dependents,
    healthInsuranceEmployee: insurance.healthEmployee, healthInsuranceEmployer: insurance.healthEmployer,
    pensionBracket: pension.amount, pensionEmployer: insurance.pensionEmployer,
    pensionEmployeeSelfRate: pensionSelfRatePercent, pensionEmployeeSelf: insurance.pensionSelf,
    supplementaryPremiumEmployee: bonusPremium.premium, incomeTaxWithheld: tax.total,
    occupationalInsuranceEmployer: insurance.occupationalEmployer, wageArrearsFundEmployer: insurance.wageArrearsFund,
    supplementaryPremiumEmployer: supplementaryEmployer,
    totalDeductions, netSalary: grossSalary - totalDeductions,
    employerCost,
    calcDetails: {
      fullMonthBaseSalary: fullBase,
      regularAllowances: structure.regularEarnings,
      service: period,
      insuredWage, declaredInsured: { labor: labor.declared, health: health.declared, pension: pension.declared },
      occupationalInsured, occupationalRatePercent,
      notes, warnings,
    } as Record<string, unknown>,
  };
}
