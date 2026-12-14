import { sql } from "drizzle-orm";
import { pgTable, text, serial, timestamp, integer, numeric, index, jsonb } from "drizzle-orm/pg-core";

/**
 * 代課代收代付（老闆 2026-12-07）：A 老師請 B 老師代課，A 先把代課費轉給公司，公司再轉給 B。
 * 業務在銷貨單上登記；財務開收款單（A 轉入）、付款單（轉給 B）時連到這一筆，主管就查得到錢進來沒、轉出去沒。
 */
export const substituteRecordsTable = pgTable("substitute_records", {
  tenantId: integer("tenant_id").notNull().default(sql`(current_setting('app.tenant_id'::text))::integer`),
  id: serial("id").primaryKey(),
  salesOrderId: integer("sales_order_id").notNull(),
  /** 原本的老師（A，付代課費的人） */
  originalTeacherId: integer("original_teacher_id").notNull(),
  /** 代課的老師（B，收代課費的人） */
  substituteTeacherId: integer("substitute_teacher_id").notNull(),
  classDate: text("class_date").notNull(),
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
  /** 公司從代課費留下的金額（不一定有）；轉給代課老師的是 amount − companyFee */
  companyFee: numeric("company_fee", { precision: 12, scale: 2 }).notNull().default("0"),
  note: text("note"),
  /** A 轉進公司的那張收款單 */
  receiptVoucherId: integer("receipt_voucher_id"),
  /** 公司轉給 B 的那張付款單 */
  paymentVoucherId: integer("payment_voucher_id"),
  /** 同步到 ICTA PRO（講師平台）的結果：狀態、說明、時間、對方編號。沒設定連線的公司是空的 */
  ictaSync: jsonb("icta_sync"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("substitute_records_order_idx").on(t.tenantId, t.salesOrderId),
  index("substitute_records_original_idx").on(t.tenantId, t.originalTeacherId),
  index("substitute_records_substitute_idx").on(t.tenantId, t.substituteTeacherId),
]);
