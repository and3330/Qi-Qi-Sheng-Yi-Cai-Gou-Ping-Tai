import { z } from "zod/v4";
import crypto from "crypto";
import { currentTenantId } from "@workspace/erp-db";
import { internalHeaders } from "../lib/internal-auth";
import { buildQuotationPdf, quotationPdfPath } from "../lib/quotation-pdf";
import { getEmailSettings, logEmail, sendEmail } from "../lib/email";
import { judgeRequest, normalizePath, trimResult } from "./admin-guard";
import { describeEndpoint } from "../lib/api-catalog";
import { currentAgent } from "./agent-caps";
import { submitAgentReview } from "./agent-review";
import { userEndpointDenial } from "./user-identity";

/**
 * AI 全權身分的工具：
 * - erp_list_endpoints／erp_request：操作 ERP 的所有模組（採購、庫存、人事、製造、資產、會計…）。
 *   做法是在伺服器內部轉呼叫既有的 /api 路由，所以必填、關帳、庫存、信用額度這些檢查全部照常生效。
 * - get_quotation_pdf／send_quotation_pdf：報價單 PDF 的下載連結、寄 Email、送到指定網址。
 */

const id = z.number().int().positive();
export const adminToolSchemas = {
  erp_whoami: z.object({}).strict(),
  erp_list_endpoints: z.object({ keyword: z.string().trim().max(60).optional() }).strict(),
  erp_request: z.object({
    method: z.enum(["GET", "POST", "PATCH", "PUT", "DELETE"]),
    path: z.string().min(2).max(300),
    query: z.record(z.string().max(60), z.union([z.string().max(300), z.number(), z.boolean()])).optional(),
    body: z.record(z.string(), z.unknown()).optional(),
    /** 沖銷、作廢、付款、刪除、核准這類動作要寫原因；要人核准時，審核的人看的就是這一句 */
    reason: z.string().trim().max(500).optional(),
  }).strict(),
  get_quotation_pdf: z.object({ quotation_id: id }).strict(),
  send_quotation_pdf: z.object({
    quotation_id: id,
    email: z.string().trim().max(200).optional(),
    webhook: z.boolean().optional(),
    message: z.string().trim().max(500).optional(),
    /** 第一次呼叫不帶：只回傳預覽和確認碼，不會寄。使用者說 OK 後帶同一組內容和確認碼再呼叫一次才寄出 */
    confirm_code: z.string().trim().max(200).optional(),
  }).strict(),
};

// ───────── 端點目錄 ─────────
interface Endpoint { method: string; path: string }
let catalog: Endpoint[] | null = null;
function collect(stack: any[], out: Endpoint[]): void {
  for (const layer of stack || []) {
    if (layer.route?.path) {
      const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      for (const path of paths) {
        if (typeof path !== "string") continue;
        for (const [method, on] of Object.entries(layer.route.methods || {})) if (on && method !== "_all") out.push({ method: method.toUpperCase(), path });
      }
    } else if (layer.handle?.stack) collect(layer.handle.stack, out);
  }
}
export async function endpointCatalog(): Promise<Endpoint[]> {
  if (!catalog) {
    const all: Endpoint[] = [];
    // 用到時才載入整套路由，避免 MCP 模組一載入就把所有路由拉進來
    const apiRouter = (await import("../routes")).default;
    collect((apiRouter as any).stack, all);
    const seen = new Set<string>();
    catalog = all.filter(e => { const key = `${e.method} ${e.path}`; if (seen.has(key)) return false; seen.add(key); return true; })
      .sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  }
  return catalog;
}

export async function listEndpoints(args: unknown) {
  const p = adminToolSchemas.erp_list_endpoints.parse(args);
  const keyword = p.keyword?.toLowerCase();
  // 路徑參數（:id）用 1 代入來判斷這個端點 AI 能不能用
  const rows = (await endpointCatalog())
    .filter(e => {
      if (!keyword) return true;
      if (e.path.toLowerCase().includes(keyword)) return true;
      // 也可以用中文找：模組或說明裡有這個字就算（例如「合約」「請款」「物料」）
      const d = describeEndpoint(e.method, e.path);
      return d.module.includes(p.keyword!) || d.label.includes(p.keyword!) || d.description.includes(p.keyword!);
    })
    .map(e => {
      const concrete = e.path.replace(/:[A-Za-z]+\??/g, "1");
      const verdict = judgeRequest(e.method, concrete, {}, { actions: currentAgent()?.actions });
      const described = describeEndpoint(e.method, e.path);
      // ERP 金鑰：再看金鑰綁定的那個人的角色能不能做
      const profile = currentAgent()?.profile;
      const roleDenial = profile && verdict.allowed ? userEndpointDenial(profile, e.method, concrete) : null;
      return { method: e.method, path: e.path, module: described.module, description: described.description, ...(verdict.allowed ? (roleDenial ? { notForYourRole: roleDenial } : {}) : verdict.review ? { needsApproval: "可以送出，要人在 ERP 核准才生效；請帶 reason" } : { humanOnly: verdict.reason }) };
    });
  const usable = rows.filter(row => !("humanOnly" in row) && !("notForYourRole" in row));
  return {
    total: rows.length, usable: usable.length,
    endpoints: (keyword ? rows : usable).slice(0, 400),
    actingAs: currentAgent()?.profile ? `${currentAgent()!.profile!.user.displayName}（${currentAgent()!.profile!.roleLabel}）` : undefined,
    note: keyword ? undefined : "只列出你可以用的端點（依金鑰綁定的使用者角色）；加 keyword（英文路徑或中文都可以，例如 purchase、salary、合約、請款、物料）可以縮小範圍並看到哪些留給人。",
    howTo: "先用 GET 讀清單或單筆了解欄位，再用 POST 新增、PATCH 修改。金額多為含稅；每一筆收入與支出都要帶 projectId。",
    tips: [
      "歷史單（Ecount 搬來的）：銷貨單 orderSource=ecount、報價／採購／進貨單 extraFields.legacy=true、收款單明細 legacy=true。只能改標題、專案、部門、備註這類不影響帳的欄位；金額、品項、狀態、客戶、日期不能改，也不能作廢或轉單。",
      "歷史發票與歷史庫存單（調撥、領用、盤點）放在 legacy-documents，用 GET /invoices/legacy、GET /sales-orders/:id/legacy-invoices 查，唯讀。",
      "員工請款：POST /my-requests 會直接送審；財務代建用 POST /payment-requests。核准、駁回、付款要由人按。",
      "人事合約在 /hr-contracts（員工、老師、臨時人員），客戶與供應商的合約在 /contracts，兩邊不會混在一起。",
      "任務可以用 taskGroup 歸組；要一次改多筆用 POST /batch/tasks/update（這個端點留給人，AI 請逐筆 PATCH /tasks/:id）。",
      "停用的資料：倉庫預設只列啟用中的（includeInactive=1 看全部）；員工 status=Active 才是在職；物料清單與工作站 status=Inactive 是已停用。",
    ],
  };
}

// ───────── 通用操作 ─────────
const baseUrl = (): string => {
  const port = Number(process.env.PORT);
  if (!Number.isInteger(port) || port <= 0) throw new Error("Server port unavailable");
  return `http://127.0.0.1:${port}`;
};

export async function erpRequest(args: unknown) {
  const p = adminToolSchemas.erp_request.parse(args);
  const tenantId = currentTenantId();
  if (!tenantId) throw new Error("Tenant context required");
  const path = normalizePath(p.path);
  if (!path) return { ok: false, status: 400, error: "路徑格式不正確：請用 /purchase-orders 這種以斜線開頭的路徑，查詢條件放在 query" };
  // 銷貨發票不能單獨開（老闆 2026-12-06）：一定從銷貨訂單開
  if (p.method === "POST" && path === "/invoices" && !/purchase/i.test(String((p.body as any)?.invoiceType ?? ""))) {
    return { ok: false, status: 400, error: "銷貨發票不能單獨建立，要從銷貨訂單開立。請先問使用者是哪一張銷貨訂單（GET /sales-orders 查），再用 POST /sales-orders/:id/invoices；還沒有銷貨訂單就先建立銷貨訂單。" };
  }
  const agent = currentAgent();
  const verdict = judgeRequest(p.method, path, p.body, { actions: agent?.actions });
  if (!verdict.allowed && verdict.review && agent && verdict.category) {
    const b = (p.body ?? {}) as Record<string, unknown>;
    const reason = String(p.reason ?? b.reason ?? b.changeReason ?? b.voidReason ?? "").trim();
    if (!reason) return { ok: false, status: 428, needsReason: true, error: "這個動作要人核准才會生效：請在 reason 寫清楚為什麼要做，審核的人才能判斷" };
    // 沖銷、作廢、取消：原因一起帶進去，核准後產生的分錄和紀錄才看得到為什麼
    const body = /\/(reverse|void|void-ecpay|cancel|write-off)$/.test(path) && b.reason === undefined ? { ...b, reason } : p.body;
    const cr = await submitAgentReview(tenantId, agent, verdict.category, { method: p.method, path, query: p.query, body }, reason);
    return { ok: true, status: 202, pending: true, requestNumber: cr.requestNumber, message: `還沒有生效。已送出異動申請 ${cr.requestNumber}，要等財務或超級管理員在 ERP 核准` };
  }
  if (!verdict.allowed) return { ok: false, status: 403, humanOnly: true, error: verdict.reason };

  const url = new URL(`/api${path}`, baseUrl());
  for (const [key, value] of Object.entries(p.query ?? {})) url.searchParams.set(key, String(value));
  const response = await fetch(url, {
    method: p.method,
    headers: { "content-type": "application/json", ...internalHeaders(tenantId, agent?.profile ? { userId: agent.profile.user.id, keyId: agent.keyId } : undefined), ...(p.reason ? { "x-change-reason": encodeURIComponent(p.reason) } : {}) },
    body: p.method === "GET" ? undefined : JSON.stringify(p.body ?? {}),
    signal: AbortSignal.timeout(60_000),
  });
  const type = response.headers.get("content-type") || "";
  if (!type.includes("application/json")) {
    return { ok: response.ok, status: response.status, note: response.ok ? "這個端點回傳的不是資料（可能是檔案），無法在這裡顯示" : "操作沒有成功" };
  }
  const json: any = await response.json().catch(() => null);
  if (!response.ok) return { ok: false, status: response.status, error: json?.error || json?.message || "操作沒有成功" };
  const trimmed = trimResult(json);
  return { ok: true, status: response.status, data: trimmed.data, ...(trimmed.truncated ? { truncated: true, total: trimmed.total, note: "資料太多只回前 100 筆，請用 query 加上搜尋或日期條件" } : {}) };
}

// ───────── 報價單 PDF ─────────
const publicBase = (): string => (process.env.PUBLIC_BASE_URL || `https://${(process.env.REPLIT_DOMAINS || "").split(",")[0]}`).replace(/\/+$/, "");
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function getQuotationPdf(args: unknown) {
  const p = adminToolSchemas.get_quotation_pdf.parse(args);
  const tenantId = currentTenantId();
  if (!tenantId) throw new Error("Tenant context required");
  const pdf = await buildQuotationPdf(p.quotation_id);
  const link = quotationPdfPath(tenantId, p.quotation_id);
  return {
    quotationId: p.quotation_id, quotationNumber: pdf.quotationNumber, customerName: pdf.customerName, grandTotal: pdf.grandTotal,
    fileName: pdf.fileName, sizeBytes: pdf.bytes.length, downloadUrl: publicBase() + link.path, expiresAt: link.expiresAt,
    note: "下載連結 7 天內有效，拿到連結的人不用登入就能下載這一張報價單。",
  };
}

const SEND_CONFIRM_TTL_MS = 24 * 60 * 60 * 1000;
type SendArgs = { quotation_id: number; email?: string; webhook?: boolean; message?: string };
function sendConfirmSignature(tenantId: number, p: SendArgs, expiresAt: number): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is required");
  return crypto.createHmac("sha256", secret).update(JSON.stringify(["send_quotation_pdf", tenantId, p.quotation_id, p.email ?? "", !!p.webhook, p.message ?? "", expiresAt])).digest("hex").slice(0, 32);
}
export function sendConfirmCode(tenantId: number, p: SendArgs, expiresAt: number): string {
  return `${expiresAt}.${sendConfirmSignature(tenantId, p, expiresAt)}`;
}
export function sendConfirmValid(tenantId: number, p: SendArgs, code: string, now = Date.now()): boolean {
  const [exp, signature] = code.split(".");
  const expiresAt = Number(exp);
  if (!Number.isSafeInteger(expiresAt) || expiresAt < now || !signature) return false;
  const expected = sendConfirmSignature(tenantId, p, expiresAt);
  return signature.length === expected.length && crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

/** 把 PDF 送出去：寄到指定 Email（附件），以及／或送到老闆預先設定的網址 */
export async function sendQuotationPdf(args: unknown) {
  const p = adminToolSchemas.send_quotation_pdf.parse(args);
  const tenantId = currentTenantId();
  if (!tenantId) throw new Error("Tenant context required");
  if (!p.email && !p.webhook) return { ok: false, error: "請指定 email（收件人）或 webhook: true（送到預先設定的網址）" };
  if (p.email && !EMAIL_RE.test(p.email)) return { ok: false, error: "Email 格式不正確" };
  const webhookUrl = (process.env.ERP_AI_PDF_WEBHOOK_URL || "").trim();
  // 正式環境只接受 https；本機開發時允許送到自己電腦上的測試接收端
  const webhookOk = /^https:\/\//.test(webhookUrl) || (process.env.NODE_ENV !== "production" && /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(webhookUrl));
  if (p.webhook && !webhookOk) return { ok: false, error: "還沒設定接收 PDF 的網址：請老闆在 Replit 的 Secrets 設定 ERP_AI_PDF_WEBHOOK_URL（https 開頭）" };

  const pdf = await buildQuotationPdf(p.quotation_id);
  // 先給預覽、使用者說 OK 才寄（老闆 2026-12-06）：確認碼綁住這一次的報價單、收件人和內容，改了任何一項就要重新確認
  if (!p.confirm_code) {
    const expiresAt = Date.now() + SEND_CONFIRM_TTL_MS;
    return {
      ok: true, pending: true, sent: false,
      preview: { quotationNumber: pdf.quotationNumber, customerName: pdf.customerName, grandTotal: pdf.grandTotal, fileName: pdf.fileName, email: p.email ?? null, webhook: !!p.webhook, message: p.message || "附上報價單，請查收。" },
      confirm_code: sendConfirmCode(tenantId, p, expiresAt),
      next: "還沒有寄出。請把報價單號、客戶、金額、收件人念給使用者確認；使用者說 OK 之後，用完全相同的內容加上 confirm_code 再呼叫一次 send_quotation_pdf 才會寄出。確認碼 24 小時內有效。",
    };
  }
  if (!sendConfirmValid(tenantId, p, p.confirm_code)) return { ok: false, error: "確認碼不對或已過期（收件人、報價單或內容改過也要重新確認）。請不帶 confirm_code 再呼叫一次，取得新的預覽給使用者確認" };
  const link = quotationPdfPath(tenantId, p.quotation_id);
  const downloadUrl = publicBase() + link.path;
  const base64 = Buffer.from(pdf.bytes).toString("base64");
  const result: Record<string, unknown> = { ok: true, quotationNumber: pdf.quotationNumber, fileName: pdf.fileName, downloadUrl, expiresAt: link.expiresAt };

  if (p.email) {
    const settings = await getEmailSettings();
    const subject = `報價單 ${pdf.quotationNumber}${pdf.customerName ? `（${pdf.customerName}）` : ""}`;
    const escape = (text: string) => text.replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]!));
    const html = `<p>您好，</p><p>${escape(p.message || "附上報價單，請查收。")}</p><p>報價單號：${escape(pdf.quotationNumber)}<br>合計：NT$ ${pdf.grandTotal.toLocaleString("en-US")}</p><p>也可以從這個連結下載（7 天內有效）：<br><a href="${downloadUrl}">${escape(pdf.fileName)}</a></p>`;
    try {
      await sendEmail({ to: p.email, subject, html, senderName: settings.senderName, replyTo: settings.replyTo, attachments: [{ filename: pdf.fileName, content: base64 }] });
      await logEmail({ docType: "quotation", docId: p.quotation_id, recipient: p.email, subject, status: "sent", trigger: "ai" });
      result.email = { sent: true, to: p.email };
    } catch (error: any) {
      await logEmail({ docType: "quotation", docId: p.quotation_id, recipient: p.email, subject, status: "failed", error: String(error?.message || error).slice(0, 300), trigger: "ai" }).catch(() => {});
      result.email = { sent: false, error: "信沒有寄出去（寄信服務沒有回應或尚未設定）" };
      result.ok = false;
    }
  }
  if (p.webhook) {
    try {
      const response = await fetch(webhookUrl, {
        method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(20_000),
        body: JSON.stringify({
          type: "quotation_pdf", quotationId: p.quotation_id, quotationNumber: pdf.quotationNumber, customerName: pdf.customerName,
          grandTotal: pdf.grandTotal, fileName: pdf.fileName, downloadUrl, expiresAt: link.expiresAt, message: p.message || null,
          contentType: "application/pdf", contentBase64: base64,
        }),
      });
      result.webhook = { delivered: response.ok, status: response.status };
      if (!response.ok) result.ok = false;
    } catch {
      result.webhook = { delivered: false, error: "指定的網址沒有回應" };
      result.ok = false;
    }
  }
  return result;
}
