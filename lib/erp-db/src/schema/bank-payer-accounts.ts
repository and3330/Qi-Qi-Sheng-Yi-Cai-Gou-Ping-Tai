import { sql } from "drizzle-orm";
import { pgTable, text, serial, timestamp, integer } from "drizzle-orm/pg-core";

/** 公司付款帳戶：產生網銀整批付款檔時，每一行都要帶付款人的通匯代碼、帳號、統編、戶名 */
export const bankPayerAccountsTable = pgTable("bank_payer_accounts", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().default(sql`(current_setting('app.tenant_id'::text))::integer`),
  label: text("label").notNull(),
  bankCode: text("bank_code").notNull(),
  accountNumber: text("account_number").notNull(),
  taxId: text("tax_id").notNull(),
  accountName: text("account_name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export type BankPayerAccount = typeof bankPayerAccountsTable.$inferSelect;
