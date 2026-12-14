import { sql } from "drizzle-orm";
import { pgTable, text, serial, timestamp, integer, numeric, index, uniqueIndex } from "drizzle-orm/pg-core";

/**
 * 講師與服務費（勞務報酬）。
 * 服務型單據（課程、活動）的成本主要是人：外聘講師的鐘點費，或自家員工額外的授課費。
 * 每一筆都要歸到專案（可再指定銷貨單），才算得出那張單、那個專案真正的毛利；
 * 同時記下所得類別、代扣稅款與二代健保補充保費，年底可以直接彙總出各人的所得資料。
 */
export const serviceFeesTable = pgTable("service_fees", {
  tenantId: integer("tenant_id").notNull().default(sql`(current_setting('app.tenant_id'::text))::integer`),
  id: serial("id").primaryKey(),
  feeNumber: text("fee_number").notNull(),
  // teacher：外聘講師（老師管理）；employee：自家員工；supplier：供應商（個人或公司，例如外部串接來的主播）
  payeeType: text("payee_type").notNull(),
  teacherId: integer("teacher_id"),
  supplierId: integer("supplier_id"),
  employeeId: integer("employee_id"),
  payeeName: text("payee_name").notNull(),
  salesOrderId: integer("sales_order_id"),
  projectId: integer("project_id").notNull(),
  departmentId: integer("department_id"),
  serviceDate: text("service_date").notNull(),
  description: text("description"),
  hours: numeric("hours", { precision: 8, scale: 2 }),
  rate: numeric("rate", { precision: 12, scale: 2 }),
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
  // 所得類別：50 薪資、9A 執行業務、9B 稿費及講演鐘點費
  incomeType: text("income_type").notNull().default("50"),
  withholdingTax: numeric("withholding_tax", { precision: 12, scale: 2 }).notNull().default("0"),
  nhiSupplement: numeric("nhi_supplement", { precision: 12, scale: 2 }).notNull().default("0"),
  netAmount: numeric("net_amount", { precision: 12, scale: 2 }).notNull(),
  // Confirmed 已登錄（已認列成本、尚未付款）、Paid 已付款、Voided 已作廢
  status: text("status").notNull().default("Confirmed"),
  paidDate: text("paid_date"),
  journalEntryId: integer("journal_entry_id"),
  paymentJournalEntryId: integer("payment_journal_entry_id"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("service_fees_number_unique").on(t.tenantId, t.feeNumber),
  index("service_fees_order_idx").on(t.tenantId, t.salesOrderId),
  index("service_fees_date_idx").on(t.tenantId, t.serviceDate),
]);

export type ServiceFee = typeof serviceFeesTable.$inferSelect;

/**
 * 服務費的分次匯款（老闆 2026-12-09）：單筆轉帳有上限，實付金額超過門檻就拆成好幾筆、隔幾天匯一筆。
 * 代扣稅款與補充保費照整筆服務費算，全部掛在第一筆；每一筆付款時各開一張傳票。
 * 沒超過門檻的服務費也有一列（一次付清），付款流程只有一套。
 */
export const serviceFeePaymentsTable = pgTable("service_fee_payments", {
  tenantId: integer("tenant_id").notNull().default(sql`(current_setting('app.tenant_id'::text))::integer`),
  id: serial("id").primaryKey(),
  serviceFeeId: integer("service_fee_id").notNull(),
  seq: integer("seq").notNull(),
  dueDate: text("due_date").notNull(),
  // 這一次實際匯出去的金額
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
  // 這一次一併認列的代扣（只有第一筆有）
  withholdingTax: numeric("withholding_tax", { precision: 12, scale: 2 }).notNull().default("0"),
  nhiSupplement: numeric("nhi_supplement", { precision: 12, scale: 2 }).notNull().default("0"),
  // Planned 預定、Paid 已匯、Cancelled 服務費作廢後取消
  status: text("status").notNull().default("Planned"),
  paidDate: text("paid_date"),
  journalEntryId: integer("journal_entry_id"),
  paidBy: text("paid_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("service_fee_payments_seq_unique").on(t.tenantId, t.serviceFeeId, t.seq),
]);

export type ServiceFeePayment = typeof serviceFeePaymentsTable.$inferSelect;
