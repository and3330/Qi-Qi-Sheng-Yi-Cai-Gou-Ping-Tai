import { sql } from "drizzle-orm";
import { pgTable, text, serial, timestamp, integer, numeric, index, uniqueIndex } from "drizzle-orm/pg-core";
import { employeesTable } from "./employees";

/**
 * 補休時數帳（勞基法第 32-1 條）：員工選擇把某一天的加班換成補休時記一筆，1 小時換 1 小時。
 * 請「補休」假時依加班發生的先後順序扣；到期或離職時沒休完的時數，
 * 依加班當天的工資計算標準折發工資，列在薪資單上（settled_* 欄位）。
 */
export const compTimeEntriesTable = pgTable("comp_time_entries", {
  tenantId: integer("tenant_id").notNull().default(sql`(current_setting('app.tenant_id'::text))::integer`),
  id: serial("id").primaryKey(),
  employeeId: integer("employee_id").notNull().references(() => employeesTable.id),
  // 來源打卡紀錄（一筆打卡紀錄只會有一筆補休）
  attendanceId: integer("attendance_id").notNull(),
  workDate: text("work_date").notNull(),
  // workday 平日、restDay 休息日、holiday 國定假日、regularLeave 例假
  dayType: text("day_type").notNull(),
  minutes: integer("minutes").notNull(),
  // 加班當時的平日每小時工資額與加班倍率，折發工資時照這個算
  hourlyWage: numeric("hourly_wage", { precision: 12, scale: 4 }).notNull(),
  rate1: numeric("rate1", { precision: 6, scale: 4 }).notNull(),
  rate2: numeric("rate2", { precision: 6, scale: 4 }).notNull(),
  expiresOn: text("expires_on").notNull(),
  settledAt: timestamp("settled_at", { withTimezone: true }),
  settledMinutes: integer("settled_minutes"),
  settledAmount: integer("settled_amount"),
  settledSlipId: integer("settled_slip_id"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("comp_time_entries_attendance_uniq").on(t.tenantId, t.attendanceId),
  index("comp_time_entries_employee_idx").on(t.tenantId, t.employeeId, t.workDate),
]);

export type CompTimeEntry = typeof compTimeEntriesTable.$inferSelect;
