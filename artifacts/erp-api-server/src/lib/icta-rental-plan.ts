/**
 * ICTA PRO 的租借用品 ↔ ERP「資產登記冊」的「用品器材」類別（老闆 2026-12-02：桌遊先在 ICTA PRO 上架，要拉回 ERP；每盒一筆；放資產不放品項）。
 * 這裡的 itemCode／itemName／itemGroup 對應資產的編號／名稱／類別名稱。
 * 這裡只做資料整理與比對（不碰資料庫、不連線），方便測試。
 *
 * - 用品號比對：ICTA 的用品代碼＝ERP 的品號，重拉不會重複建立。
 * - 租借狀態、數量、誰借走：一律以 ICTA 為準（借還是在那邊發生的）。
 * - 名稱、說明：雙向。只有 ERP 改過就推到 ICTA；只有 ICTA 改過就拉回來；兩邊都改了以 ICTA 為準。
 *   判斷方式是記住「上次同步時的內容」（base），哪一邊跟它不一樣就是哪一邊改過。
 * - ERP 自己建在「用品器材」的新品項（例如進貨建的）會推到 ICTA，狀態先是「待確認」，由那邊補照片與類型後再開放借用。
 * - 品號已經被別的分類用掉（例如拿來賣的「桌遊商品」）就不動它，列出來給人看。
 */
export const RENTAL_GROUP = "用品器材";

export interface RentalHolder { orderId: number; name: string; role: string; borrowDate: string; dueDate: string; quantity: number; overdue: boolean }
export interface RemoteRentalItem {
  code: string; name: string; description?: string; category?: string; gameTypes?: string[]; imageUrl?: string; accessories?: string;
  quantity?: number; status?: string; statusLabel?: string; active?: boolean; specs?: Record<string, string | number>;
  borrowedQuantity?: number; holders?: RentalHolder[];
}
/** 存在品項 icta_rental 欄位裡的租借現況 */
export interface RentalInfo {
  status: string; statusLabel: string; category: string; gameTypes: string[]; imageUrl: string; accessories: string;
  quantity: number; borrowedQuantity: number; holders: RentalHolder[]; syncedAt: string;
  /** 上次同步時兩邊一致的名稱與說明，用來判斷之後是哪一邊改過 */
  base?: { name: string; description: string };
}
/** 要推到 ICTA 的一筆：create＝ICTA 還沒有，update＝ERP 改過內容 */
export interface RentalPush { code: string; name: string; description: string; quantity?: number }
export interface RentalItemFields { itemCode: string; itemName: string; description: string; specification: string; status: "Active" | "Inactive"; ictaRental: RentalInfo }
export interface ExistingItem { id: number; itemCode: string; itemName: string; itemGroup: string | null; description: string | null; specification: string | null; status: string; ictaRental: unknown }
export interface RentalPlan {
  create: RentalItemFields[];
  update: Array<{ id: number; fields: RentalItemFields; changes: string[] }>;
  unchanged: number;
  skipped: string[];
  /** ERP 有、但 ICTA 清單裡已經沒有的用品器材（不會自動刪，只提醒） */
  missing: Array<{ id: number; itemCode: string; itemName: string }>;
  /** 要推到 ICTA 的：新品項與 ERP 改過的內容 */
  push: { create: Array<RentalPush & { id: number }>; update: RentalPush[] };
}

/** ICTA 的用品代碼規則：中英文字、數字、底線、連字號，最多 80 字 */
export const ictaItemCodeOk = (code: string) => /^[\p{L}\p{N}_-]{1,80}$/u.test(code);

const text = (value: unknown, max: number) => String(value ?? "").trim().slice(0, max);
const range = (min: unknown, max: unknown, unit: string) => {
  const a = Number(min), b = Number(max);
  if (Number.isFinite(a) && a > 0 && Number.isFinite(b) && b > 0) return a === b ? `${a} ${unit}` : `${a}–${b} ${unit}`;
  if (Number.isFinite(a) && a > 0) return `${a} ${unit}以上`;
  if (Number.isFinite(b) && b > 0) return `最多 ${b} ${unit}`;
  return "";
};

/** 列表上那一小段規格：人數｜時間｜年齡｜類型 */
export function rentalSpecification(item: RemoteRentalItem): string {
  const specs = item.specs ?? {};
  const age = text(specs.suitable_age, 30);
  return [range(specs.min_players, specs.max_players, "人"), range(specs.min_duration, specs.max_duration, "分鐘"), age, (item.gameTypes ?? []).join("、")]
    .filter(Boolean).join("｜").slice(0, 200);
}

export function rentalItemFields(item: RemoteRentalItem, now: string): RentalItemFields {
  const status = text(item.status, 30) || "available";
  const holders = (Array.isArray(item.holders) ? item.holders : []).slice(0, 20).map((h) => ({
    orderId: Number(h.orderId) || 0, name: text(h.name, 100), role: text(h.role, 30), borrowDate: text(h.borrowDate, 10), dueDate: text(h.dueDate, 10),
    quantity: Math.max(0, Number(h.quantity) || 0), overdue: h.overdue === true,
  }));
  return {
    itemCode: text(item.code, 100), itemName: text(item.name, 200), description: text(item.description, 8000), specification: rentalSpecification(item),
    // 只有已報廢的在 ERP 停用。暫停借用、待確認、補件用只是租借狀態，品項本身還在。
    // 不看 ICTA 的 active：那邊只要不是「可租借」active 就是 false，拿來判斷會把暫停借用的全部停用。
    status: status === "retired" ? "Inactive" : "Active",
    ictaRental: {
      status, statusLabel: text(item.statusLabel, 30) || status, category: text(item.category, 100), gameTypes: (item.gameTypes ?? []).map((t) => text(t, 50)).filter(Boolean).slice(0, 5),
      imageUrl: /^https:\/\//i.test(String(item.imageUrl ?? "")) ? text(item.imageUrl, 1000) : "", accessories: text(item.accessories, 2000),
      quantity: Math.max(0, Number(item.quantity) || 0), borrowedQuantity: Math.max(0, Number(item.borrowedQuantity) || 0), holders, syncedAt: now,
      base: { name: text(item.name, 200), description: text(item.description, 8000) },
    },
  };
}

const holderKey = (holders: RentalHolder[]) => holders.map((h) => `${h.orderId}:${h.name}:${h.dueDate}:${h.quantity}:${h.overdue}`).join("|");

/** 跟 ERP 現有的比，哪些地方不一樣（給預覽看） */
export function rentalChanges(existing: ExistingItem, next: RentalItemFields): string[] {
  const changes: string[] = [];
  const old = (existing.ictaRental ?? null) as Partial<RentalInfo> | null;
  if (existing.itemName !== next.itemName) changes.push("名稱");
  if ((existing.description ?? "") !== next.description) changes.push("說明");
  if ((existing.specification ?? "") !== next.specification) changes.push("規格");
  if (existing.status !== next.status) changes.push(next.status === "Inactive" ? "停用" : "重新啟用");
  if (!old) { changes.push("租借現況"); return changes; }
  if (old.status !== next.ictaRental.status) changes.push(`狀態：${next.ictaRental.statusLabel}`);
  if (holderKey(Array.isArray(old.holders) ? old.holders : []) !== holderKey(next.ictaRental.holders)) changes.push("誰借走");
  if (Number(old.quantity) !== next.ictaRental.quantity || Number(old.borrowedQuantity) !== next.ictaRental.borrowedQuantity) changes.push("數量");
  if ((old.imageUrl ?? "") !== next.ictaRental.imageUrl || (old.category ?? "") !== next.ictaRental.category
    || (old.accessories ?? "") !== next.ictaRental.accessories || (old.gameTypes ?? []).join("|") !== next.ictaRental.gameTypes.join("|")) changes.push("其他內容");
  return changes;
}

export function planRentalPull(remote: RemoteRentalItem[], existing: ExistingItem[], now: string): RentalPlan {
  const byCode = new Map(existing.map((row) => [row.itemCode, row]));
  const plan: RentalPlan = { create: [], update: [], unchanged: 0, skipped: [], missing: [], push: { create: [], update: [] } };
  const seen = new Set<string>();
  for (const item of remote) {
    const fields = rentalItemFields(item, now);
    if (!fields.itemCode || !fields.itemName) { plan.skipped.push(`有一筆用品沒有代碼或名稱，跳過（${fields.itemCode || fields.itemName || "空白"}）`); continue; }
    if (seen.has(fields.itemCode)) { plan.skipped.push(`代碼「${fields.itemCode}」在 ICTA 清單裡重複，只取第一筆`); continue; }
    seen.add(fields.itemCode);
    const found = byCode.get(fields.itemCode);
    if (!found) { plan.create.push(fields); continue; }
    if (found.itemGroup !== RENTAL_GROUP && !found.ictaRental) {
      plan.skipped.push(`品號「${fields.itemCode}」在 ERP 已經是「${found.itemGroup || "未分類"}」的「${found.itemName}」，沒有動它`);
      continue;
    }
    // 名稱、說明是哪一邊改過：跟上次同步的內容（base）比
    const base = (found.ictaRental as Partial<RentalInfo> | null)?.base;
    const localName = text(found.itemName, 200), localDescription = text(found.description, 8000);
    const localChanged = !!base && (localName !== base.name || localDescription !== base.description);
    const remoteChanged = !!base && (fields.itemName !== base.name || fields.description !== base.description);
    let changes: string[];
    if (localChanged && !remoteChanged && localName) {
      // 只有 ERP 改過：內容留 ERP 的，推到 ICTA
      fields.itemName = localName; fields.description = localDescription;
      fields.ictaRental.base = { name: localName, description: localDescription };
      plan.push.update.push({ code: fields.itemCode, name: localName, description: localDescription });
      changes = [...rentalChanges(found, fields), "內容推到 ICTA PRO"];
    } else {
      changes = rentalChanges(found, fields);
      if (localChanged && remoteChanged && (localName !== fields.itemName || localDescription !== fields.description)) changes.push("兩邊都改過，以 ICTA PRO 為準");
    }
    if (changes.length === 0) plan.unchanged += 1; else plan.update.push({ id: found.id, fields, changes });
  }
  for (const row of existing) {
    if (seen.has(row.itemCode)) continue;
    if (row.ictaRental) { plan.missing.push({ id: row.id, itemCode: row.itemCode, itemName: row.itemName }); continue; }
    // ERP 自己建的用品器材（還沒連動）：推到 ICTA
    if (row.itemGroup !== RENTAL_GROUP || row.status === "Inactive") continue;
    if (!ictaItemCodeOk(row.itemCode)) { plan.skipped.push(`「${row.itemName}」的品號「${row.itemCode}」有空白或特殊符號，ICTA PRO 收不了，請改品號`); continue; }
    plan.push.create.push({ id: row.id, code: row.itemCode, name: text(row.itemName, 200), description: text(row.description, 8000), quantity: 1 });
  }
  return plan;
}

/** 新品項推到 ICTA 成功之後，ERP 這邊記下的租借現況（那邊先是待確認） */
export function pushedRentalInfo(pushed: RentalPush, now: string): RentalInfo {
  return {
    status: "review", statusLabel: "待確認", category: "", gameTypes: [], imageUrl: "", accessories: "",
    quantity: pushed.quantity ?? 1, borrowedQuantity: 0, holders: [], syncedAt: now, base: { name: pushed.name, description: pushed.description },
  };
}

/** 借出中的清單：誰拿走了哪一盒（每天檢查用） */
export function rentalHolderList(rows: Array<{ itemCode: string; itemName: string; ictaRental: unknown }>): Array<RentalHolder & { itemCode: string; itemName: string }> {
  const list: Array<RentalHolder & { itemCode: string; itemName: string }> = [];
  for (const row of rows) {
    const info = row.ictaRental as Partial<RentalInfo> | null;
    for (const holder of Array.isArray(info?.holders) ? info!.holders! : []) list.push({ ...holder, itemCode: row.itemCode, itemName: row.itemName });
  }
  return list.sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.dueDate.localeCompare(b.dueDate) || a.itemCode.localeCompare(b.itemCode));
}

/** 資產登記冊「位置」欄：現在在誰手上；沒人借就寫租借狀態 */
export function rentalLocation(info: RentalInfo): string {
  const holders = Array.isArray(info.holders) ? info.holders : [];
  if (holders.length === 0) return `ICTA PRO：${info.statusLabel}`;
  const overdue = holders.some((h) => h.overdue);
  return `${overdue ? "逾期未還" : "借出"}：${holders.map((h) => h.name || "（沒有姓名）").join("、")}（應還 ${holders[0].dueDate}）`.slice(0, 200);
}
