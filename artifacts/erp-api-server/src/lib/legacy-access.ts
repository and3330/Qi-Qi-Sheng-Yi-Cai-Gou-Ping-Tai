/**
 * 歷史單據誰看得到。
 * 管理與財務角色看全部。倉庫人員（老闆 2026-12-07 開放）只看跟訂貨、採購、進出貨、庫存、生產有關的種類；
 * 薪資、預支、出勤、傳票、收款、發票這些不給看。
 */
export const LEGACY_FULL_ROLES = ["super_admin", "owner", "admin", "finance_admin", "accountant"] as const;
export const LEGACY_VIEW_ROLES = ["owner", "admin", "finance_admin", "accountant", "warehouse"] as const;

export const WAREHOUSE_LEGACY_TYPES: readonly string[] = [
  "訂貨單", "訂貨單出貨處理", "銷貨單",
  "採購單", "請購單", "進貨單",
  "倉庫調撥", "內部使用", "領料單", "庫存盤點", "庫存盤點底稿",
  "生產入庫", "生產工單", "品管要求",
];

/** 這個角色可以看的種類；null 代表不限 */
export function legacyTypesFor(role: string | null | undefined): readonly string[] | null {
  if (role && (LEGACY_FULL_ROLES as readonly string[]).includes(role)) return null;
  if (role === "warehouse") return WAREHOUSE_LEGACY_TYPES;
  return [];
}

export function canSeeLegacyType(role: string | null | undefined, docType: string): boolean {
  const allowed = legacyTypesFor(role);
  return allowed === null || allowed.includes(docType);
}
