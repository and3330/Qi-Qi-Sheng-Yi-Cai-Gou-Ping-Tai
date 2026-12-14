import { sql } from "drizzle-orm";
import {pgTable, text, serial, timestamp, numeric, integer, jsonb, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { currentActorName } from "../actor";

export const vouchersTable = pgTable("vouchers", {
  tenantId: integer("tenant_id").notNull().default(sql`(current_setting('app.tenant_id'::text))::integer`),
  id: serial("id").primaryKey(),
  voucherNumber: text("voucher_number").notNull(),
  voucherType: text("voucher_type").notNull(),
  voucherDate: text("voucher_date").notNull(),
  description: text("description"),
  totalAmount: numeric("total_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  status: text("status").notNull().default("草稿"),
  projectId: integer("project_id"),
  departmentId: integer("department_id"),
  customerId: integer("customer_id"),
  supplierId: integer("supplier_id"),
  employeeId: integer("employee_id"),
  // 收付款對象是老師時（老闆 2026-11-19：收付款單對象可以選客戶、供應商、員工、老師）
  teacherId: integer("teacher_id"),
  journalEntryId: integer("journal_entry_id"),
  items: jsonb("items").notNull().default([]),
  // 用了哪個收付款單模板，和模板自訂欄位填的值
  templateId: integer("template_id"),
  extraFields: jsonb("extra_fields").$type<Record<string, unknown>>(),
  // 誰建立的（登入帳號）。寫入時自動帶入；排程或系統自動產生的是空的
  createdBy: text("created_by").$defaultFn(() => currentActorName() as string),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [
  uniqueIndex("vouchers_voucher_number_unique").on(t.tenantId, t.voucherNumber),
]);

export const insertVoucherSchema = createInsertSchema(vouchersTable).omit({ id: true, createdAt: true, updatedAt: true, createdBy: true });
export type InsertVoucher = z.infer<typeof insertVoucherSchema>;
export type Voucher = typeof vouchersTable.$inferSelect;
