import { sql } from "drizzle-orm";
import { pgTable, text, serial, timestamp, integer, numeric } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { employeesTable } from "./employees";

export const leavesTable = pgTable("leaves", {
  tenantId: integer("tenant_id").notNull().default(sql`(current_setting('app.tenant_id'::text))::integer`),
  id: serial("id").primaryKey(),
  employeeId: integer("employee_id").notNull().references(() => employeesTable.id),
  leaveType: text("leave_type").notNull(),
  fromDate: text("from_date").notNull(),
  toDate: text("to_date").notNull(),
  // 以小時請假時 1 小時 = 0.125 天，所以要到小數 3 位
  totalDays: numeric("total_days", { precision: 7, scale: 3 }).notNull(),
  // 以小時請假的時數（整天或半天的假是空的）
  totalHours: numeric("total_hours", { precision: 6, scale: 2 }),
  // 喪假的親屬關係代碼（決定可請 8、6 或 3 天）
  relation: text("relation"),
  // 人資超過法定上限仍核給時填的原因
  overrideReason: text("override_reason"),
  reason: text("reason"),
  status: text("status").notNull().default("Pending"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertLeaveSchema = createInsertSchema(leavesTable).omit({ id: true, createdAt: true });
export type InsertLeave = z.infer<typeof insertLeaveSchema>;
export type Leave = typeof leavesTable.$inferSelect;
