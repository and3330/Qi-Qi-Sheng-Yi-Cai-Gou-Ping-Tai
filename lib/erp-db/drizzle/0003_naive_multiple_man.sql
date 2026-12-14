CREATE TABLE "punch_requests" (
	"tenant_id" integer DEFAULT (current_setting('app.tenant_id'::text))::integer NOT NULL,
	"id" serial PRIMARY KEY NOT NULL,
	"employee_id" integer NOT NULL,
	"date" text NOT NULL,
	"check_in" text,
	"check_out" text,
	"reason" text NOT NULL,
	"status" text DEFAULT 'Pending' NOT NULL,
	"requested_by" text,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	"attendance_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bank_payer_accounts" (
	"id" serial PRIMARY KEY NOT NULL,
	"tenant_id" integer DEFAULT (current_setting('app.tenant_id'::text))::integer NOT NULL,
	"label" text NOT NULL,
	"bank_code" text NOT NULL,
	"account_number" text NOT NULL,
	"tax_id" text NOT NULL,
	"account_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "substitute_records" (
	"tenant_id" integer DEFAULT (current_setting('app.tenant_id'::text))::integer NOT NULL,
	"id" serial PRIMARY KEY NOT NULL,
	"sales_order_id" integer NOT NULL,
	"original_teacher_id" integer NOT NULL,
	"substitute_teacher_id" integer NOT NULL,
	"class_date" text NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"company_fee" numeric(12, 2) DEFAULT '0' NOT NULL,
	"note" text,
	"receipt_voucher_id" integer,
	"payment_voucher_id" integer,
	"icta_sync" jsonb,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "billing_orders" (
	"id" serial PRIMARY KEY NOT NULL,
	"tenant_id" integer NOT NULL,
	"trade_no" text NOT NULL,
	"kind" text NOT NULL,
	"plan" text,
	"packs" integer,
	"amount" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"provider_trade_no" text,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comp_time_entries" (
	"tenant_id" integer DEFAULT (current_setting('app.tenant_id'::text))::integer NOT NULL,
	"id" serial PRIMARY KEY NOT NULL,
	"employee_id" integer NOT NULL,
	"attendance_id" integer NOT NULL,
	"work_date" text NOT NULL,
	"day_type" text NOT NULL,
	"minutes" integer NOT NULL,
	"hourly_wage" numeric(12, 4) NOT NULL,
	"rate1" numeric(6, 4) NOT NULL,
	"rate2" numeric(6, 4) NOT NULL,
	"expires_on" text NOT NULL,
	"settled_at" timestamp with time zone,
	"settled_minutes" integer,
	"settled_amount" integer,
	"settled_slip_id" integer,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "service_fee_payments" (
	"tenant_id" integer DEFAULT (current_setting('app.tenant_id'::text))::integer NOT NULL,
	"id" serial PRIMARY KEY NOT NULL,
	"service_fee_id" integer NOT NULL,
	"seq" integer NOT NULL,
	"due_date" text NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"withholding_tax" numeric(12, 2) DEFAULT '0' NOT NULL,
	"nhi_supplement" numeric(12, 2) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'Planned' NOT NULL,
	"paid_date" text,
	"journal_entry_id" integer,
	"paid_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "budgets_year_account_month_unique";--> statement-breakpoint
ALTER TABLE "leaves" ALTER COLUMN "total_days" SET DATA TYPE numeric(7, 3);--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "labor_insured_salary" integer;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "health_insured_salary" integer;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "pension_insured_salary" integer;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "income_tax_withholding" integer;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "bank_name" text;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "bank_code" text;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "bank_account_number" text;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "bank_account_name" text;--> statement-breakpoint
ALTER TABLE "attendance" ADD COLUMN "overtime_choice" text DEFAULT 'pay' NOT NULL;--> statement-breakpoint
ALTER TABLE "attendance" ADD COLUMN "check_in_method" text;--> statement-breakpoint
ALTER TABLE "attendance" ADD COLUMN "check_out_method" text;--> statement-breakpoint
ALTER TABLE "clock_in_locations" ADD COLUMN "nfc_token" text;--> statement-breakpoint
ALTER TABLE "leaves" ADD COLUMN "total_hours" numeric(6, 2);--> statement-breakpoint
ALTER TABLE "leaves" ADD COLUMN "relation" text;--> statement-breakpoint
ALTER TABLE "leaves" ADD COLUMN "override_reason" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "bank_name" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "bank_branch" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "bank_account_name" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "bank_account_number" text;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "bank_name" text;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "bank_code" text;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "bank_account_number" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "icta_rental" jsonb;--> statement-breakpoint
ALTER TABLE "sales_orders" ADD COLUMN "tax_included" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD COLUMN "created_by" text;--> statement-breakpoint
ALTER TABLE "salary_slips" ADD COLUMN "bonus" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "salary_slips" ADD COLUMN "annual_leave_payout" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "salary_slips" ADD COLUMN "comp_time_payout" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "salary_slips" ADD COLUMN "supplementary_premium_employee" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "salary_slips" ADD COLUMN "income_tax_withheld" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "salary_slips" ADD COLUMN "occupational_insurance_employer" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "salary_slips" ADD COLUMN "wage_arrears_fund_employer" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "salary_slips" ADD COLUMN "supplementary_premium_employer" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "salary_slips" ADD COLUMN "calc_details" jsonb;--> statement-breakpoint
ALTER TABLE "payroll_settings" ADD COLUMN "occupational_accident_rate" numeric(6, 4);--> statement-breakpoint
ALTER TABLE "payroll_settings" ADD COLUMN "comp_time_expiry_months" integer;--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "teacher_id" integer;--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "created_by" text;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "icta_rental" jsonb;--> statement-breakpoint
ALTER TABLE "bank_reconciliation_entries" ADD COLUMN "matched_journal_entry_id" integer;--> statement-breakpoint
ALTER TABLE "bank_reconciliation_entries" ADD COLUMN "counterparty" text;--> statement-breakpoint
ALTER TABLE "bank_statements" ADD COLUMN "account_id" integer;--> statement-breakpoint
ALTER TABLE "bank_statements" ADD COLUMN "period_start" date;--> statement-breakpoint
ALTER TABLE "bank_statements" ADD COLUMN "period_end" date;--> statement-breakpoint
ALTER TABLE "teachers" ADD COLUMN "bank_code" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "paid_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "leave_grants" ADD COLUMN "settled_slip_id" integer;--> statement-breakpoint
ALTER TABLE "service_fees" ADD COLUMN "supplier_id" integer;--> statement-breakpoint
ALTER TABLE "salary_components" ADD COLUMN "is_regular" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "budgets" ADD COLUMN "department_id" integer;--> statement-breakpoint
ALTER TABLE "budgets" ADD COLUMN "project_id" integer;--> statement-breakpoint
ALTER TABLE "punch_requests" ADD CONSTRAINT "punch_requests_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comp_time_entries" ADD CONSTRAINT "comp_time_entries_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "substitute_records_order_idx" ON "substitute_records" USING btree ("tenant_id","sales_order_id");--> statement-breakpoint
CREATE INDEX "substitute_records_original_idx" ON "substitute_records" USING btree ("tenant_id","original_teacher_id");--> statement-breakpoint
CREATE INDEX "substitute_records_substitute_idx" ON "substitute_records" USING btree ("tenant_id","substitute_teacher_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_orders_trade_no_unique" ON "billing_orders" USING btree ("trade_no");--> statement-breakpoint
CREATE UNIQUE INDEX "comp_time_entries_attendance_uniq" ON "comp_time_entries" USING btree ("tenant_id","attendance_id");--> statement-breakpoint
CREATE INDEX "comp_time_entries_employee_idx" ON "comp_time_entries" USING btree ("tenant_id","employee_id","work_date");--> statement-breakpoint
CREATE UNIQUE INDEX "service_fee_payments_seq_unique" ON "service_fee_payments" USING btree ("tenant_id","service_fee_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "budgets_scope_unique" ON "budgets" USING btree ("tenant_id","fiscal_year","account_id","month",COALESCE("department_id", 0),COALESCE("project_id", 0));