import { sql } from "drizzle-orm";
import { pgTable, text, serial, timestamp, integer, numeric, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { employeesTable } from "./employees";

export const attendanceTable = pgTable("attendance", {
  tenantId: integer("tenant_id").notNull().default(sql`(current_setting('app.tenant_id'::text))::integer`),
  id: serial("id").primaryKey(),
  employeeId: integer("employee_id").notNull().references(() => employeesTable.id),
  date: text("date").notNull(),
  status: text("status").notNull(),
  checkIn: text("check_in"),
  checkOut: text("check_out"),
  workingHours: numeric("working_hours", { precision: 5, scale: 2 }),
  // 打卡強化: 遲到/早退分鐘數、加班時數 (依班別計算), 打卡位置與備註
  lateMinutes: integer("late_minutes").notNull().default(0),
  earlyLeaveMinutes: integer("early_leave_minutes").notNull().default(0),
  overtimeHours: numeric("overtime_hours", { precision: 5, scale: 2 }).notNull().default("0"),
  // 加班要領加班費（pay）還是換補休（comp，勞基法第 32-1 條，1 小時換 1 小時）
  overtimeChoice: text("overtime_choice").notNull().default("pay"),
  shiftTypeId: integer("shift_type_id"),
  checkInLocation: text("check_in_location"),
  checkOutLocation: text("check_out_location"),
  // 圍欄驗證通過的打卡地點名稱（如「公司」）
  checkInLocationName: text("check_in_location_name"),
  checkOutLocationName: text("check_out_location_name"),
  // 打卡方式：nfc＝碰辦公室的 NFC 貼紙；空白＝一般打卡頁
  checkInMethod: text("check_in_method"),
  checkOutMethod: text("check_out_method"),
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("attendance_emp_date_uniq").on(t.tenantId, t.employeeId, t.date),
]);

export const insertAttendanceSchema = createInsertSchema(attendanceTable).omit({ id: true, createdAt: true });
export type InsertAttendance = z.infer<typeof insertAttendanceSchema>;
export type Attendance = typeof attendanceTable.$inferSelect;

// 補卡申請：員工忘記打卡時自己送，主管或人資核准後才寫進打卡紀錄
export const punchRequestsTable = pgTable("punch_requests", {
  tenantId: integer("tenant_id").notNull().default(sql`(current_setting('app.tenant_id'::text))::integer`),
  id: serial("id").primaryKey(),
  employeeId: integer("employee_id").notNull().references(() => employeesTable.id),
  date: text("date").notNull(),
  // 只補其中一個時間時，另一個是空的（核准時沿用原本打卡紀錄上的時間）
  checkIn: text("check_in"),
  checkOut: text("check_out"),
  reason: text("reason").notNull(),
  // Pending 待審、Approved 已核准、Rejected 已駁回、Cancelled 本人撤回
  status: text("status").notNull().default("Pending"),
  requestedBy: text("requested_by"),
  reviewedBy: text("reviewed_by"),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  reviewNote: text("review_note"),
  attendanceId: integer("attendance_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export type PunchRequest = typeof punchRequestsTable.$inferSelect;
