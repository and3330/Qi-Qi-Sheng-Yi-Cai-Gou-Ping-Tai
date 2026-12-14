import { sql } from "drizzle-orm";
import { pgTable, text, serial, timestamp, integer, numeric, uniqueIndex, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { employeesTable } from "./employees";

export const salarySlipsTable = pgTable("salary_slips", {
  tenantId: integer("tenant_id").notNull().default(sql`(current_setting('app.tenant_id'::text))::integer`),
  id: serial("id").primaryKey(),
  employeeId: integer("employee_id").notNull().references(() => employeesTable.id),
  year: integer("year").notNull(),
  month: integer("month").notNull(),
  // 這筆薪資成本歸屬的專案
  projectId: integer("project_id"),
  baseSalary: integer("base_salary").notNull(),
  overtimePay: integer("overtime_pay").notNull().default(0),
  otherAllowances: integer("other_allowances").notNull().default(0),
  // 薪資項目明細（加項已含在 otherAllowances、減項已含在 otherDeductions）
  components: jsonb("components").$type<Array<{ componentId: number | null; name: string; kind: string; amount: number; insurable?: boolean; regular?: boolean }> | null>(),
  // 獎金（非經常性給與，例如年終、績效獎金）；已含在 grossSalary
  bonus: integer("bonus").notNull().default(0),
  // 特休期滿或離職沒休完折發的工資；已含在 grossSalary
  annualLeavePayout: integer("annual_leave_payout").notNull().default(0),
  // 補休到期或離職沒休完折發的加班費；已含在 grossSalary
  compTimePayout: integer("comp_time_payout").notNull().default(0),
  // 薪資項目的減項合計（福利金、借支扣回等），已含在 totalDeductions
  otherDeductions: integer("other_deductions").notNull().default(0),
  attendanceDeduction: integer("attendance_deduction").notNull().default(0),
  attendanceSummary: jsonb("attendance_summary").$type<{
    presentDays: number;
    lateCount: number;
    totalLateMinutes: number;
    earlyLeaveCount: number;
    totalWorkingHours: number;
    totalOvertimeHours: number;
    leaveDays: number;
    absentDays: number;
    workingDays: number;
  } | null>(),
  grossSalary: integer("gross_salary").notNull(),
  laborInsuranceBracket: integer("labor_insurance_bracket").notNull(),
  laborInsuranceEmployee: integer("labor_insurance_employee").notNull(),
  laborInsuranceEmployer: integer("labor_insurance_employer").notNull(),
  healthInsuranceBracket: integer("health_insurance_bracket").notNull(),
  healthInsuranceDependents: integer("health_insurance_dependents").notNull().default(0),
  healthInsuranceEmployee: integer("health_insurance_employee").notNull(),
  healthInsuranceEmployer: integer("health_insurance_employer").notNull(),
  pensionBracket: integer("pension_bracket").notNull(),
  pensionEmployer: integer("pension_employer").notNull(),
  pensionEmployeeSelfRate: integer("pension_employee_self_rate").notNull().default(0),
  pensionEmployeeSelf: integer("pension_employee_self").notNull().default(0),
  // 員工自付的二代健保補充保費（獎金累計超過投保金額 4 倍的部分）；已含在 totalDeductions
  supplementaryPremiumEmployee: integer("supplementary_premium_employee").notNull().default(0),
  // 代扣的薪資所得稅；已含在 totalDeductions
  incomeTaxWithheld: integer("income_tax_withheld").notNull().default(0),
  // 雇主負擔：職災保險、工資墊償基金、二代健保補充保費
  occupationalInsuranceEmployer: integer("occupational_insurance_employer").notNull().default(0),
  wageArrearsFundEmployer: integer("wage_arrears_fund_employer").notNull().default(0),
  supplementaryPremiumEmployer: integer("supplementary_premium_employer").notNull().default(0),
  // 計算說明：破月比例、加班明細、提醒事項（新規則上線後產生的薪資單才有）
  calcDetails: jsonb("calc_details").$type<Record<string, unknown> | null>(),
  totalDeductions: integer("total_deductions").notNull(),
  netSalary: integer("net_salary").notNull(),
  status: text("status").notNull().default("draft"),
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [
  uniqueIndex("salary_slips_emp_ym_uniq").on(t.tenantId, t.employeeId, t.year, t.month),
]);

export const insertSalarySlipSchema = createInsertSchema(salarySlipsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertSalarySlip = z.infer<typeof insertSalarySlipSchema>;
export type SalarySlip = typeof salarySlipsTable.$inferSelect;
