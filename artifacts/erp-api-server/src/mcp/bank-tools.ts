import { z } from "zod/v4";
import { asc } from "drizzle-orm";
import { db, currentTenantId, departmentsTable, orderTemplatesTable, projectsTable } from "@workspace/erp-db";
import { id } from "./drafts";
import { currentAgent } from "./agent-caps";
import { internalHeaders } from "../lib/internal-auth";

/**
 * 銀行對帳的 MCP 工具（老闆 2026-12-06：對帳功能做完了，要讓 AI 助理直接操作）。
 *
 * 全部轉呼叫「銀行對帳」頁面用的同一批 /api 路由，所以匯入格式、配對規則、關帳、
 * 「收入費用要歸專案」這些檢查都跟人在畫面上操作一樣，也以金鑰綁定的那個人的角色把關。
 * 入帳會產生已過帳分錄，但每一筆都可以用 undo_bank_entry_posting 取消。
 */
const entryStatus = z.enum(["Unmatched", "Matched", "Posted"]);
export const bankToolSchemas = {
  list_bank_statements: z.object({}).strict(),
  get_bank_statement: z.object({ statement_id: id, match_status: entryStatus.optional(), limit: z.number().int().min(1).max(300).default(150) }).strict(),
  import_bank_statement: z.object({
    account_id: id,
    file_name: z.string().trim().min(5).max(120).regex(/\.(csv|txt|pdf)$/i, "file_name must end with .csv, .txt or .pdf"),
    text: z.string().min(1).max(2_000_000).optional(),
    base64: z.string().min(1).max(7_000_000).optional(),
  }).strict().refine(p => (p.text === undefined) !== (p.base64 === undefined), "Give exactly one of text or base64"),
  auto_match_bank_statement: z.object({ statement_id: id }).strict(),
  get_bank_entry_candidates: z.object({ entry_id: id }).strict(),
  unmatch_bank_entry: z.object({ entry_id: id }).strict(),
  post_bank_entries: z.object({
    entry_ids: z.array(id).min(1).max(200),
    account_id: id, bank_account_id: id.optional(),
    project_id: id.optional(), department_id: id.optional(),
    description: z.string().trim().max(200).optional(),
  }).strict(),
  undo_bank_entry_posting: z.object({ entry_id: id }).strict(),
  set_bank_statement_status: z.object({ statement_id: id, status: z.enum(["Pending", "Reconciled"]) }).strict(),
  list_sales_order_options: z.object({ project_id: id.optional() }).strict(),
};

/** 以金鑰綁定的使用者身分，在伺服器內部呼叫 ERP 自己的 /api 路由 */
export async function callErp(method: string, path: string, body?: unknown | FormData): Promise<{ ok: boolean; status: number; json: any }> {
  const tenantId = currentTenantId();
  if (!tenantId) throw new Error("Tenant context required");
  const port = Number(process.env.PORT);
  if (!Number.isInteger(port) || port <= 0) throw new Error("Server port unavailable");
  const agent = currentAgent();
  const form = body instanceof FormData;
  const response = await fetch(`http://127.0.0.1:${port}/api${path}`, {
    method,
    headers: {
      ...(form || body === undefined ? {} : { "content-type": "application/json" }),
      ...internalHeaders(tenantId, agent?.profile ? { userId: agent.profile.user.id, keyId: agent.keyId } : undefined),
    },
    body: body === undefined ? undefined : form ? (body as FormData) : JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  const json: any = await response.json().catch(() => null);
  return { ok: response.ok, status: response.status, json };
}
const failed = (r: { status: number; json: any }, fallback: string) => ({ ok: false, status: r.status, error: r.json?.error || fallback, ...(r.json?.errors ? { details: r.json.errors } : {}) });

const entryView = (e: any) => ({
  entryId: e.id, date: e.transactionDate, description: e.description, counterparty: e.counterparty ?? null, reference: e.reference ?? null,
  direction: Number(e.credit) > 0 ? "deposit" : "withdrawal", amount: Number(e.credit) > 0 ? Number(e.credit) : Number(e.debit), balance: Number(e.balance),
  status: e.matchStatus, voucherNumber: e.voucherNumber ?? null, journalEntryNumber: e.journalEntryNumber ?? null, journalDescription: e.journalDescription ?? null,
});

export async function listBankStatements() {
  const r = await callErp("GET", "/bank-statements");
  if (!r.ok) return failed(r, "讀不到對帳單");
  return { statements: (r.json as any[]).slice(0, 100).map(s => ({
    statementId: s.id, bankName: s.bankName, accountId: s.accountId, accountNumber: s.accountNumber,
    periodStart: s.periodStart, periodEnd: s.periodEnd, statementDate: s.statementDate,
    openingBalance: Number(s.openingBalance), closingBalance: Number(s.closingBalance), status: s.status, unmatchedCount: s.unmatchedCount,
  })) };
}

export async function getBankStatement(args: unknown) {
  const p = bankToolSchemas.get_bank_statement.parse(args);
  const r = await callErp("GET", `/bank-statements/${p.statement_id}`);
  if (!r.ok) return failed(r, "找不到這張對帳單");
  const s = r.json;
  const all: any[] = s.entries ?? [];
  const count = (status: string) => all.filter(e => e.matchStatus === status).length;
  const sum = (rows: any[], key: "debit" | "credit") => Math.round(rows.reduce((n, e) => n + Number(e[key]), 0) * 100) / 100;
  const unmatched = all.filter(e => e.matchStatus === "Unmatched");
  const picked = p.match_status ? all.filter(e => e.matchStatus === p.match_status) : all;
  return {
    statementId: s.id, bankName: s.bankName, account: s.account, accountNumber: s.accountNumber,
    periodStart: s.periodStart, periodEnd: s.periodEnd, status: s.status,
    openingBalance: Number(s.openingBalance), closingBalance: Number(s.closingBalance),
    // 帳上餘額和銀行期末餘額的差，就是還沒對完的部分
    bookBalance: s.bookBalance, difference: s.bookBalance == null ? null : Math.round((Number(s.closingBalance) - Number(s.bookBalance)) * 100) / 100,
    counts: { total: all.length, matched: count("Matched"), posted: count("Posted"), unmatched: unmatched.length },
    unmatchedTotals: { deposits: sum(unmatched, "credit"), withdrawals: sum(unmatched, "debit") },
    entries: picked.slice(0, p.limit).map(entryView), entriesShown: Math.min(picked.length, p.limit), entriesMatching: picked.length,
  };
}

export async function importBankStatement(args: unknown) {
  const p = bankToolSchemas.import_bank_statement.parse(args);
  const bytes = p.text !== undefined ? Buffer.from(p.text, "utf-8") : Buffer.from(p.base64!, "base64");
  if (bytes.length === 0) return { ok: false, error: "檔案內容是空的" };
  if (bytes.length > 5 * 1024 * 1024) return { ok: false, error: "檔案超過 5 MB" };
  if (/\.pdf$/i.test(p.file_name) && p.text !== undefined) return { ok: false, error: "PDF 要用 base64 傳原始檔；或改傳 CSV 文字" };
  const form = new FormData();
  form.append("accountId", String(p.account_id));
  form.append("file", new Blob([new Uint8Array(bytes)]), p.file_name);
  const r = await callErp("POST", "/bank-statements/import", form);
  if (!r.ok) return failed(r, "匯入失敗");
  return { statementId: r.json.statementId, imported: r.json.imported, skipped: r.json.skipped, warnings: r.json.errors ?? [], nextStep: "接著用 auto_match_bank_statement 自動對帳" };
}

export async function autoMatchBankStatement(args: unknown) {
  const p = bankToolSchemas.auto_match_bank_statement.parse(args);
  const r = await callErp("POST", `/bank-reconciliation/auto-match/${p.statement_id}`);
  if (!r.ok) return failed(r, "自動對帳失敗");
  return { ...r.json, nextStep: "還沒配到的用 get_bank_statement（match_status: Unmatched）列出來：帳上有的用 match_bank_entry 配對，帳上沒有的（手續費、利息）用 post_bank_entries 入帳，其餘請人補開收付款單" };
}

export async function getBankEntryCandidates(args: unknown) {
  const p = bankToolSchemas.get_bank_entry_candidates.parse(args);
  const r = await callErp("GET", `/bank-reconciliation/entries/${p.entry_id}/candidates`);
  if (!r.ok) return failed(r, "找不到這筆銀行明細");
  return { entryId: p.entry_id, journals: r.json.journals ?? [] };
}

export async function matchBankEntryToJournal(entryId: number, journalEntryId: number) {
  const r = await callErp("PATCH", `/bank-reconciliation/entries/${entryId}/match`, { matchedJournalEntryId: journalEntryId });
  if (!r.ok) return failed(r, "配對失敗");
  return { entryId, journalEntryId, voucherId: r.json.matchedVoucherId ?? null, status: r.json.matchStatus };
}

export async function unmatchBankEntry(args: unknown) {
  const p = bankToolSchemas.unmatch_bank_entry.parse(args);
  const r = await callErp("PATCH", `/bank-reconciliation/entries/${p.entry_id}/match`, { matchedVoucherId: null, matchedJournalEntryId: null });
  if (!r.ok) return failed(r, "取消配對失敗");
  return { entryId: p.entry_id, status: r.json.matchStatus };
}

export async function postBankEntries(args: unknown) {
  const p = bankToolSchemas.post_bank_entries.parse(args);
  const r = await callErp("POST", "/bank-reconciliation/post-batch", {
    entryIds: [...new Set(p.entry_ids)], accountId: p.account_id,
    ...(p.bank_account_id !== undefined ? { bankAccountId: p.bank_account_id } : {}),
    ...(p.project_id !== undefined ? { projectId: p.project_id } : {}),
    ...(p.department_id !== undefined ? { departmentId: p.department_id } : {}),
    ...(p.description ? { description: p.description } : {}),
  });
  if (!r.ok) return failed(r, "入帳失敗，沒有任何一筆入帳");
  return { posted: r.json.posted, journalEntryNumbers: r.json.journalEntryNumbers, note: "每筆各自一張已過帳分錄；要取消用 undo_bank_entry_posting" };
}

export async function undoBankEntryPosting(args: unknown) {
  const p = bankToolSchemas.undo_bank_entry_posting.parse(args);
  const r = await callErp("DELETE", `/bank-reconciliation/entries/${p.entry_id}/journal`);
  if (!r.ok) return failed(r, "取消入帳失敗");
  return { entryId: p.entry_id, status: r.json.matchStatus };
}

export async function setBankStatementStatus(args: unknown) {
  const p = bankToolSchemas.set_bank_statement_status.parse(args);
  const r = await callErp("PATCH", `/bank-statements/${p.statement_id}/status`, { status: p.status });
  if (!r.ok) return failed(r, "更新失敗");
  return { statementId: p.statement_id, status: r.json.status };
}

/** 開銷貨訂單前要先知道的選項：有哪些類別（訂單模組）、專案、部門（老闆 2026-12-06） */
export async function listSalesOrderOptions(args: unknown) {
  const p = bankToolSchemas.list_sales_order_options.parse(args);
  const templates = (await db.select().from(orderTemplatesTable).orderBy(asc(orderTemplatesTable.sortOrder)))
    .filter((t: any) => t.isActive && (p.project_id === undefined || t.projectId === null || t.projectId === p.project_id));
  const projects = await db.select({ id: projectsTable.id, name: projectsTable.name, status: projectsTable.status }).from(projectsTable).orderBy(asc(projectsTable.name)).limit(300);
  const departments = await db.select({ id: departmentsTable.id, name: departmentsTable.name }).from(departmentsTable).orderBy(asc(departmentsTable.name)).limit(200);
  return {
    categories: templates.map((t: any) => ({
      template_id: t.id, name: t.name, onlyForProjectId: t.projectId ?? null,
      fields: (Array.isArray(t.fieldSchema) ? t.fieldSchema : []).map((f: any) => ({ name: f.name, label: f.label, type: f.type, required: !!f.required, ...(Array.isArray(f.options) ? { options: f.options } : {}) })),
    })),
    projects, departments,
    howTo: "create_sales_order 用 template_id 指定類別，欄位值放 extra_fields（鍵是 fields 的 name，必填的都要填）；專案用 project_id、部門用 department_id。使用者沒說清楚是哪個類別、專案或部門時，先問他，不要自己猜。",
  };
}
