import { describe, expect, it } from "vitest";
import {
  MINIMUM_WAGE, PAYROLL_RATES, allocateCompTime, annualLeavePayoutAmount, bonusSupplementaryPremium, compTimeAvailable, compTimeExpiry,
  compTimePayoutAmount, compTimePayouts, computeInsurance, computeMonthlyOvertime, computeSlipAmounts, dayTypeOf, effectiveOvertimeRates,
  employerSupplementaryPremium, hourlyWageBase, hoursToMinutes, incomeTaxWithholding, leaveYearEnd, legalFigures, minimumWageWarnings,
  overtimeTierPay, prorate, servicePeriod,
} from "../payroll-rules";

const RATES = PAYROLL_RATES[2026];
// 用法定分數倍率（1 又 1/3、1 又 2/3），數字好驗算
const LEGAL = { rate1: 4 / 3, rate2: 5 / 3 };
// 2026-11：11/2（一）平日、11/7（六）休息日、11/8（日）例假；假設 11/12（四）是國定假日
const HOLIDAYS = new Set(["2026-11-12"]);

describe("法定數字", () => {
  it("2026 年最低工資與費率", () => {
    expect(MINIMUM_WAGE[2026]).toEqual({ monthly: 29500, hourly: 196 });
    expect(RATES.laborOrdinaryRate + RATES.employmentRate).toBeCloseTo(0.125);
    expect(RATES.healthRate).toBe(0.0517);
    expect(RATES.supplementaryRate).toBe(0.0211);
    expect(RATES.wageArrearsFundRate).toBe(0.00025);
    expect(RATES.pensionEmployerRate).toBe(0.06);
  });

  it("沒有當年度費率時沿用最近一年並提醒", () => {
    expect(legalFigures(2026).notes).toEqual([]);
    const next = legalFigures(2027);
    expect(next.rates).toBe(RATES);
    expect(next.minimumWage).toEqual({ monthly: 30900, hourly: 205 });
    expect(next.notes.join()).toContain("2027 年的勞健保費率");
  });
});

describe("日別", () => {
  it("星期六是休息日、星期日是例假、行事曆假日是國定假日", () => {
    expect(dayTypeOf("2026-11-02", HOLIDAYS)).toBe("workday");
    expect(dayTypeOf("2026-11-07", HOLIDAYS)).toBe("restDay");
    expect(dayTypeOf("2026-11-08", HOLIDAYS)).toBe("regularLeave");
    expect(dayTypeOf("2026-11-12", HOLIDAYS)).toBe("holiday");
    // 行事曆的連假包含週末時，週末仍照休息日／例假
    expect(dayTypeOf("2026-11-07", new Set(["2026-11-07"]))).toBe("restDay");
    // 之後要改成其他星期幾只要換這個設定
    expect(dayTypeOf("2026-11-02", HOLIDAYS, { restDay: 1, regularLeave: 2 })).toBe("restDay");
  });
});

describe("加班費", () => {
  it("平日每小時工資額 =（本薪＋經常性津貼）÷ 240", () => {
    expect(hourlyWageBase(36000, 0)).toBe(150);
    expect(hourlyWageBase(36000, 2400)).toBe(160);
  });

  it("設定的倍率低於法定時用法定下限，1.34／1.67 照用", () => {
    expect(effectiveOvertimeRates(1.34, 1.67)).toEqual({ rate1: 1.34, rate2: 1.67 });
    expect(effectiveOvertimeRates(1, 1)).toEqual({ rate1: 4 / 3, rate2: 5 / 3 });
  });

  it("打卡紀錄的小時換回實際分鐘數", () => {
    expect(hoursToMinutes("2.83")).toBe(170);
    expect(hoursToMinutes("0.33")).toBe(20);
    expect(hoursToMinutes("0.02")).toBe(1);
    expect(hoursToMinutes(null)).toBe(0);
  });

  it("平日：前 2 小時 1 又 1/3，再 2 小時 1 又 2/3", () => {
    // 時薪 150：2 小時 = 400；4 小時 = 400 + 500 = 900
    expect(overtimeTierPay("workday", 120, 150, LEGAL)).toBeCloseTo(400);
    expect(overtimeTierPay("workday", 240, 150, LEGAL)).toBeCloseTo(900);
    // 20 分鐘照實算：150 × 4/3 × 20/60 = 66.67
    expect(overtimeTierPay("workday", 20, 150, LEGAL)).toBeCloseTo(66.67, 2);
  });

  it("休息日：前 2 小時 1 又 1/3，第 3–8 小時 1 又 2/3，第 9–12 小時 2 又 2/3", () => {
    expect(overtimeTierPay("restDay", 120, 150, LEGAL)).toBeCloseTo(400);
    expect(overtimeTierPay("restDay", 480, 150, LEGAL)).toBeCloseTo(400 + 6 * 250);
    expect(overtimeTierPay("restDay", 720, 150, LEGAL)).toBeCloseTo(400 + 1500 + 4 * 400);
  });

  it("一個月的加班費：依日別分開算，假日出勤加發一日工資", () => {
    const result = computeMonthlyOvertime({
      holidays: HOLIDAYS, hourlyWage: 150, dailyWage: 1200, rates: LEGAL,
      records: [
        { date: "2026-11-02", workedMinutes: 660, overtimeMinutes: 180 }, // 平日加班 3 小時：400 + 250
        { date: "2026-11-03", workedMinutes: 480, overtimeMinutes: 0 },
        { date: "2026-11-07", workedMinutes: 540, overtimeMinutes: 60 }, // 休息日 9 小時：400 + 1500 + 400
        { date: "2026-11-12", workedMinutes: 600, overtimeMinutes: 120 }, // 國定假日 10 小時：加發一日 1200，超過 8 小時的 2 小時 400
      ],
    });
    expect(result.overtimePay).toBe(650 + 2300 + 400);
    expect(result.holidayPay).toBe(1200);
    expect(result.totalPay).toBe(4550);
    expect(result.lines.map(l => l.dayType)).toEqual(["workday", "restDay", "holiday"]);
    // 計入 46 小時上限：3 + 9 + 2
    expect(result.monthlyOvertimeMinutes).toBe(14 * 60);
    expect(result.warnings).toEqual([]);
  });

  it("國定假日只做半天也加發一整天的工資", () => {
    const result = computeMonthlyOvertime({
      holidays: HOLIDAYS, hourlyWage: 150, dailyWage: 1200, rates: LEGAL,
      records: [{ date: "2026-11-12", workedMinutes: 240, overtimeMinutes: 0 }],
    });
    expect(result.holidayPay).toBe(1200);
    expect(result.overtimePay).toBe(0);
  });

  it("選擇換補休的那一天不發加班費，但時數仍計入每月上限", () => {
    const result = computeMonthlyOvertime({
      holidays: HOLIDAYS, hourlyWage: 150, dailyWage: 1200, rates: LEGAL,
      records: [
        { date: "2026-11-02", workedMinutes: 600, overtimeMinutes: 120, choice: "comp" },
        { date: "2026-11-03", workedMinutes: 600, overtimeMinutes: 120, choice: "pay" },
      ],
    });
    expect(result.overtimePay).toBe(400);
    expect(result.compMinutes).toBe(120);
    expect(result.monthlyOvertimeMinutes).toBe(240);
  });

  it("超過一天 12 小時、一個月 46 小時、例假出勤會提醒（不擋）", () => {
    const records = Array.from({ length: 16 }, (_, i) => ({ date: `2026-11-${String(i + 9).padStart(2, "0")}`, workedMinutes: 720, overtimeMinutes: 240 }))
      .filter(r => !["2026-11-14", "2026-11-15", "2026-11-21", "2026-11-22"].includes(r.date));
    const result = computeMonthlyOvertime({
      hourlyWage: 150, dailyWage: 1200, rates: LEGAL,
      records: [...records, { date: "2026-11-02", workedMinutes: 780, overtimeMinutes: 300 }, { date: "2026-11-08", workedMinutes: 120, overtimeMinutes: 0 }],
    });
    expect(result.warnings.some(w => w.includes("2026-11-02") && w.includes("12 小時"))).toBe(true);
    expect(result.warnings.some(w => w.includes("46 小時"))).toBe(true);
    expect(result.warnings.some(w => w.includes("例假"))).toBe(true);
    expect(result.overtimePay).toBeGreaterThan(0);
  });
});

describe("最低工資", () => {
  it("月薪低於每月最低工資、時薪低於每小時最低工資會提醒", () => {
    expect(minimumWageWarnings({ year: 2026, monthlyWage: 29500 })).toEqual([]);
    expect(minimumWageWarnings({ year: 2026, monthlyWage: 29499 })[0]).toContain("29,500");
    expect(minimumWageWarnings({ year: 2026, hourlyWage: 195 })[0]).toContain("196");
    expect(minimumWageWarnings({ year: 2026, hourlyWage: 196 })).toEqual([]);
    expect(minimumWageWarnings({ year: 2027, monthlyWage: 30000 })[0]).toContain("30,900");
  });
});

describe("破月", () => {
  it("整個月在職", () => {
    expect(servicePeriod({ year: 2026, month: 11, joinDate: "2024-03-01" })).toMatchObject({
      daysInMonth: 30, serviceDays: 30, fullMonth: true, insuranceDays: 30, healthCharged: true,
    });
  });

  it("月中到職：薪資按日曆天數、勞保按 30 天制、健保收整月", () => {
    const p = servicePeriod({ year: 2026, month: 10, joinDate: "2026-10-16" });
    expect(p).toMatchObject({ daysInMonth: 31, serviceDays: 16, fullMonth: false, insuranceDays: 15, healthCharged: true });
    expect(prorate(31000, p)).toBe(16000);
  });

  it("月中離職：健保當月不收；月底離職收整月", () => {
    const mid = servicePeriod({ year: 2026, month: 11, joinDate: "2024-03-01", leaveDate: "2026-11-20" });
    expect(mid).toMatchObject({ serviceDays: 20, insuranceDays: 20, healthCharged: false });
    const end = servicePeriod({ year: 2026, month: 10, joinDate: "2024-03-01", leaveDate: "2026-10-31" });
    expect(end).toMatchObject({ serviceDays: 31, fullMonth: true, insuranceDays: 30, healthCharged: true });
  });

  it("31 日到職算 1 天；還沒到職或已離職是 0 天", () => {
    expect(servicePeriod({ year: 2026, month: 10, joinDate: "2026-10-31" })).toMatchObject({ serviceDays: 1, insuranceDays: 1 });
    expect(servicePeriod({ year: 2026, month: 10, joinDate: "2026-11-01" }).serviceDays).toBe(0);
    expect(servicePeriod({ year: 2026, month: 12, joinDate: "2024-01-01", leaveDate: "2026-11-30" }).serviceDays).toBe(0);
  });
});

describe("保費", () => {
  const base = { rates: RATES, laborInsured: 36300, healthInsured: 36300, pensionInsured: 36300, dependents: 0, pensionSelfRatePercent: 0, occupationalRatePercent: null, insuranceDays: 30, healthCharged: true };

  it("整月：和原本的算法一樣（勞保兩項分開四捨五入）", () => {
    const r = computeInsurance(base);
    // 36,300 × 11.5% × 20% = 834.9 → 835；36,300 × 1% × 20% = 72.6 → 73
    expect(r.laborEmployee).toBe(908);
    expect(r.laborEmployer).toBe(Math.round(36300 * 0.115 * 0.7) + Math.round(36300 * 0.01 * 0.7));
    expect(r.healthEmployee).toBe(Math.round(36300 * 0.0517 * 0.3));
    expect(r.healthEmployer).toBe(Math.round(36300 * 0.0517 * 0.6 * 1.56));
    expect(r.pensionEmployer).toBe(2178);
    expect(r.occupationalEmployer).toBe(0);
    // 工資墊償基金 萬分之 2.5：36,300 × 0.00025 = 9.075 → 9
    expect(r.wageArrearsFund).toBe(9);
  });

  it("破月：勞保、勞退按天數，健保月底不在職不收", () => {
    const r = computeInsurance({ ...base, insuranceDays: 15, healthCharged: false, occupationalRatePercent: 0.11, pensionSelfRatePercent: 6 });
    expect(r.laborEmployee).toBe(Math.round(36300 * 0.115 * 0.2 / 2) + Math.round(36300 * 0.01 * 0.2 / 2));
    expect(r.healthEmployee).toBe(0);
    expect(r.healthEmployer).toBe(0);
    expect(r.pensionEmployer).toBe(1089);
    expect(r.pensionSelf).toBe(1089);
    // 職災 0.11%：36,300 × 0.0011 ÷ 2 = 19.965 → 20
    expect(r.occupationalEmployer).toBe(20);
  });

  it("健保眷屬最多算 3 口", () => {
    expect(computeInsurance({ ...base, dependents: 5 }).healthEmployee).toBe(Math.round(36300 * 0.0517 * 0.3 * 4));
  });

  it("獎金補充保費：累計超過投保金額 4 倍的部分才收", () => {
    // 健保署範例：投保金額 42,000（4 倍 168,000），之前已領 170,000，這次 50,000 → 費基 50,000 → 1,055
    expect(bonusSupplementaryPremium({ bonus: 50000, bonusBeforeThisYear: 170000, healthInsured: 42000, rates: RATES })).toEqual({ base: 50000, premium: 1055 });
    // 這次才跨過門檻：只收超過的部分
    expect(bonusSupplementaryPremium({ bonus: 100000, bonusBeforeThisYear: 100000, healthInsured: 42000, rates: RATES })).toEqual({ base: 32000, premium: 675 });
    expect(bonusSupplementaryPremium({ bonus: 100000, bonusBeforeThisYear: 0, healthInsured: 42000, rates: RATES }).premium).toBe(0);
    expect(bonusSupplementaryPremium({ bonus: 0, bonusBeforeThisYear: 999999, healthInsured: 42000, rates: RATES }).premium).toBe(0);
    expect(bonusSupplementaryPremium({ bonus: 50_000_000, bonusBeforeThisYear: 0, healthInsured: 42000, rates: RATES }).base).toBe(10_000_000);
  });

  it("雇主補充保費 =（支付薪資 − 投保金額）× 2.11%", () => {
    expect(employerSupplementaryPremium({ salaryPaid: 50000, healthInsured: 42000, rates: RATES })).toBe(169);
    expect(employerSupplementaryPremium({ salaryPaid: 40000, healthInsured: 42000, rates: RATES })).toBe(0);
  });

  it("扣繳：有填每月扣繳稅額照扣；沒填但達起扣標準只提醒；獎金達標扣 5%", () => {
    expect(incomeTaxWithholding({ manualMonthlyAmount: 2500, monthlyPay: 95000, bonus: 0, rates: RATES })).toMatchObject({ total: 2500, warning: null });
    const noManual = incomeTaxWithholding({ manualMonthlyAmount: null, monthlyPay: 90501, bonus: 0, rates: RATES });
    expect(noManual.total).toBe(0);
    expect(noManual.warning).toContain("90,501");
    expect(incomeTaxWithholding({ manualMonthlyAmount: null, monthlyPay: 90500, bonus: 0, rates: RATES }).warning).toBeNull();
    expect(incomeTaxWithholding({ manualMonthlyAmount: 0, monthlyPay: 200000, bonus: 0, rates: RATES })).toMatchObject({ total: 0, warning: null });
    expect(incomeTaxWithholding({ manualMonthlyAmount: null, monthlyPay: 40000, bonus: 100000, rates: RATES })).toMatchObject({ bonus: 5000, total: 5000 });
    expect(incomeTaxWithholding({ manualMonthlyAmount: null, monthlyPay: 40000, bonus: 90500, rates: RATES }).bonus).toBe(0);
  });
});

describe("補休", () => {
  const entry = (id: number, workDate: string, minutes: number, extra: Record<string, unknown> = {}) => ({
    id, workDate, expiresOn: "2027-02-28", minutes, dayType: "workday", hourlyWage: 150, rate1: 4 / 3, rate2: 5 / 3, ...extra,
  });

  it("期限是特休年度的最後一天，約定月數較早就用約定的", () => {
    expect(leaveYearEnd("2024-03-01", "2026-11-11")).toBe("2027-02-28");
    expect(leaveYearEnd("2026-09-01", "2026-11-11")).toBe("2027-08-31");
    expect(compTimeExpiry("2026-11-11", "2024-03-01", null)).toBe("2027-02-28");
    expect(compTimeExpiry("2026-11-11", "2024-03-01", 2)).toBe("2027-01-10");
    // 約定 6 個月會超過特休年度末日，以末日為準
    expect(compTimeExpiry("2026-11-11", "2024-03-01", 6)).toBe("2027-02-28");
  });

  it("依加班先後順序扣補休，1 小時換 1 小時", () => {
    const entries = [entry(2, "2026-11-10", 120), entry(1, "2026-11-03", 180)];
    const { used, unallocated } = allocateCompTime(entries, [{ date: "2026-11-20", minutes: 240 }]);
    expect(used.get(1)).toBe(180);
    expect(used.get(2)).toBe(60);
    expect(unallocated).toBe(0);
    expect(compTimeAvailable(entries, [{ date: "2026-11-20", minutes: 240 }], "2026-11-25")).toBe(60);
    // 加班之前的日子不能先休、過期的不能休
    expect(compTimeAvailable(entries, [], "2026-11-05")).toBe(180);
    expect(compTimeAvailable(entries, [], "2027-03-01")).toBe(0);
  });

  it("沒休完的補休依加班當天的標準折發：剩下的是後段時數", () => {
    // 平日加班 3 小時（時薪 150）：400 + 250 = 650；休掉 2 小時後剩第 3 小時 → 250
    expect(compTimePayoutAmount(entry(1, "2026-11-03", 180), 180)).toBe(650);
    expect(compTimePayoutAmount(entry(1, "2026-11-03", 180), 60)).toBe(250);
    // 休息日 9 小時全部沒休：400 + 1500 + 400
    expect(compTimePayoutAmount(entry(1, "2026-11-07", 540, { dayType: "restDay" }), 540)).toBe(2300);
    expect(compTimePayoutAmount(entry(1, "2026-11-03", 180), 0)).toBe(0);
  });

  it("到期或離職時列出要折發的補休，已結清的不重複", () => {
    const entries = [
      entry(1, "2026-11-03", 180, { expiresOn: "2026-12-31" }),
      entry(2, "2026-11-10", 120, { expiresOn: "2027-02-28" }),
      entry(3, "2026-10-01", 60, { expiresOn: "2026-11-30", settledAt: new Date(), settledMinutes: 60 }),
    ];
    const uses = [{ date: "2026-11-20", minutes: 120 }];
    expect(compTimePayouts({ entries, uses, cutoff: "2026-12-30" })).toEqual([]);
    expect(compTimePayouts({ entries, uses, cutoff: "2026-12-31" })).toEqual([
      { entryId: 1, workDate: "2026-11-03", expiresOn: "2026-12-31", minutes: 60, amount: 250, reason: "expired" },
    ]);
    // 離職：還沒到期的也一起結
    const resigned = compTimePayouts({ entries, uses, cutoff: "2026-12-15", resignationDate: "2026-12-10" });
    expect(resigned.map(p => [p.entryId, p.minutes, p.amount, p.reason])).toEqual([[1, 60, 250, "resigned"], [2, 120, 400, "resigned"]]);
  });
});

describe("特休折發工資", () => {
  it("一日工資 =（本薪＋經常性津貼）÷ 30", () => {
    expect(annualLeavePayoutAmount(3, 36000, 0)).toBe(3600);
    expect(annualLeavePayoutAmount(3, 36000, 3000)).toBe(3900);
    expect(annualLeavePayoutAmount(0.5, 36000, 3000)).toBe(650);
  });
});

describe("薪資單", () => {
  const BRACKETS = [29500, 30300, 31800, 33300, 34800, 36300, 38200, 40100, 42000, 43900, 45800];
  const bracketLookup = (type: string, wage: number) => {
    if (type === "occupational") return null;
    return BRACKETS.find(b => wage <= b) ?? BRACKETS[BRACKETS.length - 1];
  };
  const base = {
    year: 2026, month: 11, baseSalary: 36000, joinDate: "2024-03-01", bracketLookup,
    components: [
      { componentId: 1, name: "伙食津貼", kind: "earning", amount: 3000, insurable: false, regular: true },
      { componentId: 2, name: "職務加給", kind: "earning", amount: 2000, insurable: true, regular: true },
      { componentId: 3, name: "福利金", kind: "deduction", amount: 200 },
    ],
  };

  it("整月：投保薪資用本薪加列入投保的固定津貼查級距，不跟著加班費浮動", () => {
    const withOt = computeSlipAmounts({ ...base, overtimePay: 8000, occupationalRatePercent: 0.11 });
    const noOt = computeSlipAmounts({ ...base, overtimePay: 0, occupationalRatePercent: 0.11 });
    // 36,000 + 2,000 = 38,000 → 級距 38,200
    expect(withOt.laborInsuranceBracket).toBe(38200);
    expect(noOt.laborInsuranceBracket).toBe(38200);
    expect(withOt.grossSalary).toBe(36000 + 8000 + 5000);
    expect(withOt.netSalary).toBe(withOt.grossSalary - withOt.totalDeductions);
    expect(withOt.totalDeductions).toBe(withOt.laborInsuranceEmployee + withOt.healthInsuranceEmployee + 200);
    expect(withOt.occupationalInsuranceEmployer).toBe(Math.round(38200 * 0.0011));
    expect(withOt.wageArrearsFundEmployer).toBe(Math.round(38200 * 0.00025));
    // 雇主補充保費：（49,000 − 38,200）× 2.11%
    expect(withOt.supplementaryPremiumEmployer).toBe(Math.round(10800 * 0.0211));
    expect(withOt.employerCost).toBe(withOt.laborInsuranceEmployer + withOt.healthInsuranceEmployer + withOt.pensionEmployer
      + withOt.occupationalInsuranceEmployer + withOt.wageArrearsFundEmployer + withOt.supplementaryPremiumEmployer);
    expect(withOt.calcDetails.warnings).toEqual([]);
  });

  it("員工資料有申報投保薪資就用申報的（勞保、健保、勞退可以不同）", () => {
    const r = computeSlipAmounts({ ...base, declared: { labor: 45800, health: 50600, pension: null }, occupationalRatePercent: 0.11 });
    expect(r.laborInsuranceBracket).toBe(45800);
    expect(r.healthInsuranceBracket).toBe(50600);
    expect(r.pensionBracket).toBe(38200);
  });

  it("月中到職：本薪與固定津貼按比例，健保收整月，並寫明算式", () => {
    const r = computeSlipAmounts({ ...base, joinDate: "2026-11-16", occupationalRatePercent: 0.11 });
    expect(r.baseSalary).toBe(18000);
    expect(r.components.map(c => c.amount)).toEqual([1500, 1000, 200]);
    expect(r.otherAllowances).toBe(2500);
    expect(r.grossSalary).toBe(20500);
    expect(r.laborInsuranceEmployee).toBe(Math.round(38200 * 0.115 * 0.2 / 2) + Math.round(38200 * 0.01 * 0.2 / 2));
    expect(r.healthInsuranceEmployee).toBe(Math.round(38200 * 0.0517 * 0.3));
    expect((r.calcDetails.notes as string[]).join()).toContain("在職 15 天 ÷ 當月 30 天");
  });

  it("月中離職：健保當月不收", () => {
    const r = computeSlipAmounts({ ...base, leaveDate: "2026-11-10", occupationalRatePercent: 0.11 });
    expect(r.baseSalary).toBe(12000);
    expect(r.healthInsuranceEmployee).toBe(0);
    expect(r.healthInsuranceEmployer).toBe(0);
  });

  it("這個月不在職不能產生薪資單", () => {
    expect(() => computeSlipAmounts({ ...base, joinDate: "2026-12-01" })).toThrow("不在職");
  });

  it("獎金、特休與補休折發列入應發；補充保費與扣繳列入扣繳", () => {
    const r = computeSlipAmounts({
      ...base, bonus: 200000, bonusBeforeThisYear: 0, annualLeavePayout: 3900, compTimePayout: 650,
      manualWithholding: 1500, occupationalRatePercent: 0.11,
    });
    expect(r.grossSalary).toBe(36000 + 5000 + 200000 + 3900 + 650);
    // 200,000 − 38,200 × 4 = 47,200 → × 2.11% = 996
    expect(r.supplementaryPremiumEmployee).toBe(996);
    // 每月扣繳 1,500 + 獎金 5% 10,000
    expect(r.incomeTaxWithheld).toBe(11500);
    expect(r.totalDeductions).toBe(r.laborInsuranceEmployee + r.healthInsuranceEmployee + 200 + 996 + 11500);
    expect(r.netSalary).toBe(r.grossSalary - r.totalDeductions);
  });

  it("提醒：低於最低工資、沒設定職災費率、達扣繳起扣標準", () => {
    const low = computeSlipAmounts({ ...base, baseSalary: 24000, components: [] });
    const warnings = (low.calcDetails.warnings as string[]).join("\n");
    expect(warnings).toContain("低於 2026 年每月最低工資");
    expect(warnings).toContain("職災保險費率");
    const high = computeSlipAmounts({ ...base, baseSalary: 120000, occupationalRatePercent: 0.11 });
    expect((high.calcDetails.warnings as string[]).join()).toContain("起扣標準");
  });
});
