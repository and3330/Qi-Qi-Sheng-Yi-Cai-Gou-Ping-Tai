import { pgTable, text, serial, timestamp, boolean, integer, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

/** SaaS 租戶（每家公司一筆）。月繳 NT$900／年繳 NT$10,000，AI 點數獨立計算。 */
export const tenantsTable = pgTable("tenants", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  companyCode: text("company_code"),
  /** trialing | active | past_due | canceled */
  status: text("status").notNull().default("trialing"),
  /** 內部/創始租戶免收費（例如 1 號租戶育邦） */
  isExempt: boolean("is_exempt").notNull().default(false),
  trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
  /** 已付費可用到哪一天（綠界預付制）；null 表示沒有期限（舊資料或免收費） */
  paidUntil: timestamp("paid_until", { withTimezone: true }),
  stripeCustomerId: text("stripe_customer_id"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  aiCredits: integer("ai_credits").notNull().default(10),
  contactEmail: text("contact_email"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => ({
  companyCodeUnique: uniqueIndex("tenants_company_code_unique").on(t.companyCode),
}));

/** AI 點數異動紀錄（購買/扣點），stripe_ref 唯一避免重複入點 */
export const creditTransactionsTable = pgTable("credit_transactions", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull(),
  delta: integer("delta").notNull(),
  balanceAfter: integer("balance_after").notNull(),
  reason: text("reason").notNull(),
  stripeRef: text("stripe_ref"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  stripeRefUnique: uniqueIndex("credit_tx_stripe_ref_unique").on(t.stripeRef).where(sql`${t.stripeRef} IS NOT NULL`),
}));

/** 線上付款訂單（綠界）：訂閱費與 AI 點數。trade_no 唯一，付款通知靠它防重複入帳 */
export const billingOrdersTable = pgTable("billing_orders", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull(),
  tradeNo: text("trade_no").notNull(),
  /** subscription | credits */
  kind: text("kind").notNull(),
  /** monthly | yearly（訂閱才有） */
  plan: text("plan"),
  /** AI 點數包數（買點數才有） */
  packs: integer("packs"),
  amount: integer("amount").notNull(),
  /** pending | paid | failed */
  status: text("status").notNull().default("pending"),
  providerTradeNo: text("provider_trade_no"),
  paidAt: timestamp("paid_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  tradeNoUnique: uniqueIndex("billing_orders_trade_no_unique").on(t.tradeNo),
}));

export const insertTenantSchema = createInsertSchema(tenantsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertTenant = z.infer<typeof insertTenantSchema>;
export type Tenant = typeof tenantsTable.$inferSelect;
export type CreditTransaction = typeof creditTransactionsTable.$inferSelect;
export type BillingOrder = typeof billingOrdersTable.$inferSelect;
