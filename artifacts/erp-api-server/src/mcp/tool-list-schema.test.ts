import { describe, expect, it, vi } from "vitest";

// 這個測試只看參數格式、不連資料庫；CI 沒有 DATABASE_URL，給一個不會被用到的位址讓模組載得起來
vi.hoisted(() => { process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:1/unused"; });
import { toolInputSchema } from "./index";
import { toolSchemas } from "./tools";

// 工具清單只要有一個工具的參數格式最外層不是物件，Claude 會整份拒收，所有工具都叫不到（2026-12-06）
describe("MCP tool list input schemas", () => {
  it("every tool is listed as a top-level object without anyOf/oneOf/allOf", () => {
    for (const [name, schema] of Object.entries(toolSchemas)) {
      const json = toolInputSchema(schema as any);
      expect(json.type, name).toBe("object");
      for (const key of ["anyOf", "oneOf", "allOf"]) expect(json[key], `${name}.${key}`).toBeUndefined();
    }
  });

  it("create_document_draft keeps every doc_type and requires it", () => {
    const json: any = toolInputSchema(toolSchemas.create_document_draft as any);
    expect(json.required).toContain("doc_type");
    expect(json.properties.doc_type.enum.length).toBeGreaterThan(1);
  });
});

// 老闆 2026-12-06：發票一定從銷貨訂單開；銷貨訂單要能指定類別、專案、部門；銀行對帳整套給 AI 用
describe("MCP tool arguments (2026-12-06)", () => {
  const draft = toolSchemas.create_document_draft;
  it("a sales invoice draft must name its sales order; the old standalone shape is refused", () => {
    expect(draft.safeParse({ doc_type: "sales_invoice", payload: { salesOrderId: 12 } }).success).toBe(true);
    expect(draft.safeParse({ doc_type: "sales_invoice", payload: { salesOrderId: 12, items: [{ itemName: "第一期", quantity: 1, rate: 5000 }] } }).success).toBe(true);
    expect(draft.safeParse({ doc_type: "sales_invoice", payload: { customerId: 1, invoiceDate: "2026-12-06", items: [{ itemId: 1, quantity: 1, rate: 100 }] } }).success).toBe(false);
    expect(draft.safeParse({ doc_type: "sales_invoice", payload: {} }).success).toBe(false);
  });

  it("create_sales_order accepts category, project, department and category fields", () => {
    const base = { customer_id: 1, order_date: "2026-12-06", items: [{ item_name: "課程", quantity: 1, rate: 1000 }] };
    expect(toolSchemas.create_sales_order.safeParse({ ...base, template_id: 3, project_id: 5, department_id: 2, extra_fields: { location: "台北", weeks: 8 } }).success).toBe(true);
    expect(toolSchemas.create_sales_order.safeParse({ ...base, template_id: "3" }).success).toBe(false);
  });

  it("match_bank_entry takes exactly one of voucher_id or journal_entry_id", () => {
    const m = toolSchemas.match_bank_entry;
    expect(m.safeParse({ entry_id: 1, voucher_id: 2 }).success).toBe(true);
    expect(m.safeParse({ entry_id: 1, journal_entry_id: 2 }).success).toBe(true);
    expect(m.safeParse({ entry_id: 1 }).success).toBe(false);
    expect(m.safeParse({ entry_id: 1, voucher_id: 2, journal_entry_id: 3 }).success).toBe(false);
  });

  it("import_bank_statement needs a csv/txt/pdf name and exactly one of text or base64", () => {
    const i = toolSchemas.import_bank_statement;
    expect(i.safeParse({ account_id: 1, file_name: "cathay-11.csv", text: "日期,提出,存入\n1151102,,100" }).success).toBe(true);
    expect(i.safeParse({ account_id: 1, file_name: "cathay-11.pdf", base64: "JVBERi0=" }).success).toBe(true);
    expect(i.safeParse({ account_id: 1, file_name: "cathay-11.xlsx", text: "x" }).success).toBe(false);
    expect(i.safeParse({ account_id: 1, file_name: "cathay-11.csv" }).success).toBe(false);
    expect(i.safeParse({ account_id: 1, file_name: "cathay-11.csv", text: "x", base64: "eA==" }).success).toBe(false);
  });
});

describe("寄報價單要先確認", () => {
  it("確認碼只對同一張報價單、同一個收件人、同樣內容有效，過期就失效", async () => {
    process.env.SESSION_SECRET ||= "test-only-secret";
    const { sendConfirmCode, sendConfirmValid } = await import("./admin-tools");
    const args = { quotation_id: 7, email: "a@example.com", message: "hi" };
    const expiresAt = 2_000_000;
    const code = sendConfirmCode(1, args, expiresAt);
    expect(sendConfirmValid(1, args, code, 1_000_000)).toBe(true);
    expect(sendConfirmValid(1, { ...args, email: "b@example.com" }, code, 1_000_000)).toBe(false);
    expect(sendConfirmValid(1, { ...args, quotation_id: 8 }, code, 1_000_000)).toBe(false);
    expect(sendConfirmValid(2, args, code, 1_000_000)).toBe(false);
    expect(sendConfirmValid(1, args, code, 3_000_000)).toBe(false);
    expect(sendConfirmValid(1, args, "garbage", 1_000_000)).toBe(false);
  });
});
