import { describe, expect, it, vi } from "vitest";

// 不連資料庫：資料表只需要欄位名稱可以被引用
vi.mock("@workspace/erp-db", () => {
  const table = (columns: string[]) => Object.fromEntries(columns.map(c => [c, { name: c }]));
  return { teachersTable: table(["id", "teacherId", "idNumber", "email", "phone"]), employeesTable: table(["id", "employeeId", "email"]), suppliersTable: table(["id", "supplierCode", "taxId", "email", "mobile", "phone", "name"]) };
});

import { normalizeEvent, type PersonData } from "../integration-format";
import { blankFieldsToFill, externalPersonCode, placeholderEmail, processPerson, supplierFieldsOf } from "../integration-person";

const base = (data: Record<string, unknown>) => ({ source: "sy-live", kind: "person", externalId: "streamer-12", occurredAt: "2026-12-09", data });

describe("人員建檔格式", () => {
  it("整理欄位：Email 轉小寫、日期只留日期、金額是 0", () => {
    const parsed = normalizeEvent(base({ role: "teacher", number: "S0012", name: " 王小美 ", email: "A@Example.com", birthDate: "1999-01-02T00:00:00Z", bankName: "國泰世華" }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.event.amount).toBe(0);
    expect(parsed.event.summary).toBe("老師 王小美（S0012）");
    expect(parsed.event.data as PersonData).toEqual({ role: "teacher", number: "S0012", name: "王小美", email: "a@example.com", birthDate: "1999-01-02", bankName: "國泰世華" });
  });
  it.each([
    [{ name: "王小美" }, "人員種類"],
    [{ role: "vendor", name: "王小美" }, "人員種類"],
    [{ role: "employee", name: "" }, "姓名"],
    [{ role: "employee", name: "王", email: "not-an-email" }, "Email"],
    [{ role: "employee", name: "王", joinDate: "2026-13-40" }, "到職日"],
  ])("格式不對會擋 %#", (data, message) => {
    const parsed = normalizeEvent(base(data));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toContain(message);
  });
});

describe("人員建檔的小工具", () => {
  it("編號是來源代號大寫加對方編號", () => {
    expect(externalPersonCode("sy-live", "S0012")).toBe("SY-LIVE-S0012");
  });
  it("只補 ERP 還空著的欄位，不蓋掉已經有的", () => {
    expect(blankFieldsToFill({ phone: "0911", email: null, bankName: " " }, { phone: "0922", email: "a@b.c", bankName: "國泰", })).toEqual({ email: "a@b.c", bankName: "國泰" });
    expect(blankFieldsToFill({ phone: "0911" }, { phone: undefined })).toEqual({});
  });
  it("佔位信箱只有安全字元", () => {
    expect(placeholderEmail("SY-LIVE-P 01")).toBe("sy-live-p-01@placeholder.local");
  });
});

/** 假的交易物件：依序回傳預先排好的查詢結果，並記下寫入的內容 */
function fakeTx(selectResults: unknown[][]) {
  const inserted: any[] = [], updated: any[] = [];
  const chain = (result: unknown[]) => {
    const node: any = { from: () => node, where: () => node, orderBy: () => node, limit: () => Promise.resolve(result), then: (resolve: any) => resolve(result) };
    return node;
  };
  return {
    inserted, updated,
    select: () => chain(selectResults.shift() ?? []),
    insert: () => ({ values: (row: any) => { inserted.push(row); return { returning: () => Promise.resolve([{ id: 501, ...row }]) }; } }),
    update: () => ({ set: (patch: any) => { updated.push(patch); return { where: () => Promise.resolve() }; } }),
  };
}
const source = { id: 1, code: "sy-live", name: "神洋直播後台", defaultDepartmentId: 7 } as any;
const event = { id: 9, externalId: "staff-3", occurredAt: "2026-12-09" } as any;

describe("人員建檔的處理", () => {
  it("沒有這位老師就新增，編號用來源代號＋對方編號", async () => {
    const tx = fakeTx([[], []]);
    const result = await processPerson(tx, source, event, { role: "teacher", number: "S0012", name: "王小美", phone: "0900", bankName: "國泰世華" });
    expect(tx.inserted[0]).toMatchObject({ teacherId: "SY-LIVE-S0012", name: "王小美", phone: "0900", bankName: "國泰世華" });
    expect(tx.inserted[0].notes).toContain("神洋直播後台");
    expect(result.teacherId).toBe(501);
  });
  it("老師已經在清單裡就不重複新增，只補空白欄位", async () => {
    const tx = fakeTx([[{ id: 3, teacherId: "SY-LIVE-S0012", name: "王小美", phone: "0911", bankName: null }]]);
    const result = await processPerson(tx, source, event, { role: "teacher", number: "S0012", name: "王小美", phone: "0900", bankName: "國泰世華" });
    expect(tx.inserted).toHaveLength(0);
    expect(tx.updated).toEqual([{ bankName: "國泰世華" }]);
    expect(result).toMatchObject({ teacherId: 3 });
  });
  it("新增員工：沒有 Email 放佔位信箱，到職日沒給用送件日，不帶薪資", async () => {
    const tx = fakeTx([[]]);
    const result = await processPerson(tx, source, event, { role: "employee", number: "P0003", name: "李大同", position: "經紀人" });
    expect(tx.inserted[0]).toMatchObject({ employeeId: "SY-LIVE-P0003", firstName: "李大同", lastName: "", email: "sy-live-p0003@placeholder.local", dateOfJoining: "2026-12-09", departmentId: 7, designation: "經紀人" });
    expect(tx.inserted[0].salary).toBeUndefined();
    expect(result.summary).toContain("佔位信箱");
  });
  it("員工用 Email 認到既有的人就不重複新增", async () => {
    const tx = fakeTx([[], [{ id: 8, employeeId: "EMP-1", firstName: "李大同", lastName: "", email: "li@example.com", phone: "0911" }]]);
    const result = await processPerson(tx, source, event, { role: "employee", number: "P0003", name: "李大同", email: "li@example.com", phone: "0922" });
    expect(tx.inserted).toHaveLength(0);
    expect(tx.updated).toHaveLength(0);
    expect(result).toMatchObject({ employeeId: 8 });
  });
});

describe("主播建成供應商", () => {
  it("role 可以填 supplier，摘要寫供應商", () => {
    const parsed = normalizeEvent(base({ role: "supplier", number: "S0012", name: "王小美" }));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.event.summary).toBe("供應商 王小美（S0012）");
  });
  it("人員報酬的領款人可以是供應商", () => {
    const parsed = normalizeEvent({ source: "sy-live", kind: "payout", externalId: "payroll-1-service", occurredAt: "2026-12-09", data: { type: "service", amount: 30000, incomeType: "50", payee: { kind: "supplier", externalId: "S0012", name: "王小美" } } });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect((parsed.event.data as any).payee.kind).toBe("supplier");
  });
  it("供應商欄位：電話放手機、身分證放統一編號、銀行與分行合成一格", () => {
    expect(supplierFieldsOf({ email: "a@example.com", phone: "0900000000", idNumber: "A123456789", registeredAddress: "新北市", bankName: "國泰世華", bankBranch: "板橋分行" }))
      .toEqual({ email: "a@example.com", mobile: "0900000000", taxId: "A123456789", address: "新北市", bankName: "國泰世華 板橋分行", bankCode: undefined, bankAccountNumber: undefined });
    expect(supplierFieldsOf({}).bankName).toBeUndefined();
  });
  it("供應商欄位：銀行通匯代碼與帳號有給就帶進來", () => {
    const full = supplierFieldsOf({ bankName: "013國泰世華", bankBranch: "板橋分行", bankCode: "013-0017", bankAccountNumber: "0123 4567-8901" });
    expect(full.bankCode).toBe("0130017");
    expect(full.bankAccountNumber).toBe("012345678901");
    // 沒給代碼時，銀行名稱開頭的 3 碼先帶進來
    expect(supplierFieldsOf({ bankName: "004臺灣銀行" }).bankCode).toBe("004");
    expect(supplierFieldsOf({ bankName: "國泰世華" }).bankCode).toBeUndefined();
    // 位數不對的代碼、不是數字的帳號都不收
    expect(supplierFieldsOf({ bankCode: "01300" }).bankCode).toBeUndefined();
    expect(supplierFieldsOf({ bankAccountNumber: "abc" }).bankAccountNumber).toBeUndefined();
  });
});
