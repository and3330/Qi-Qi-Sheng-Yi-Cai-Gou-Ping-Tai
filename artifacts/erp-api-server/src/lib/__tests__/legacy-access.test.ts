import { describe, expect, it } from "vitest";
import { canSeeLegacyType, legacyTypesFor } from "../legacy-access";

describe("歷史單據：誰看得到哪些種類", () => {
  it.each(["super_admin", "owner", "admin", "finance_admin", "accountant"])("%s 看全部", (role) => {
    expect(legacyTypesFor(role)).toBeNull();
    expect(canSeeLegacyType(role, "薪資明細")).toBe(true);
  });

  it.each(["訂貨單", "訂貨單出貨處理", "採購單", "進貨單", "倉庫調撥", "庫存盤點", "生產入庫"])("倉管看得到 %s", (type) => {
    expect(canSeeLegacyType("warehouse", type)).toBe(true);
  });

  it.each(["薪資明細", "員工預支", "預支還款", "出勤紀錄", "收款單", "一般憑證", "應收憑證", "應付憑證", "內部戶頭轉帳", "進項銷項明細", "銷項發票明細", "報價單"])(
    "倉管看不到 %s",
    (type) => { expect(canSeeLegacyType("warehouse", type)).toBe(false); },
  );

  it.each(["sales", "manager", "viewer", "employee", null, undefined])("%s 什麼都看不到", (role) => {
    expect(legacyTypesFor(role)).toEqual([]);
    expect(canSeeLegacyType(role, "訂貨單")).toBe(false);
  });
});
