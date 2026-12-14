-- 銀行對帳流程（老闆 2026-12-06）：對帳單綁定銀行科目、對帳期間；明細可以配對到分錄（不只收付款單）
ALTER TABLE bank_statements ADD COLUMN IF NOT EXISTS account_id integer;
ALTER TABLE bank_statements ADD COLUMN IF NOT EXISTS period_start date;
ALTER TABLE bank_statements ADD COLUMN IF NOT EXISTS period_end date;
ALTER TABLE bank_reconciliation_entries ADD COLUMN IF NOT EXISTS matched_journal_entry_id integer;
ALTER TABLE bank_reconciliation_entries ADD COLUMN IF NOT EXISTS counterparty text;
CREATE INDEX IF NOT EXISTS bank_reconciliation_entries_statement_idx ON bank_reconciliation_entries (statement_id);
