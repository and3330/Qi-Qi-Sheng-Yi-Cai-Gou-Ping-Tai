import { describe, expect, it } from "vitest";
import { planRentalPull, pushedRentalInfo, rentalHolderList, rentalLocation, rentalItemFields, rentalSpecification, RENTAL_GROUP, type ExistingItem, type RemoteRentalItem } from "../icta-rental-plan";

const NOW = "2026-12-02T01:00:00.000Z";
const remote = (over: Partial<RemoteRentalItem> = {}): RemoteRentalItem => ({
  code: "BG-001-A", name: "卡坦島", description: "經典策略", category: "桌遊", gameTypes: ["策略"], imageUrl: "https://cdn.example/a.jpg",
  quantity: 1, status: "available", statusLabel: "可租借", active: true, specs: { min_players: 3, max_players: 4, min_duration: 60, max_duration: 90, suitable_age: "10+" },
  borrowedQuantity: 0, holders: [], ...over,
});
const existingFrom = (item: RemoteRentalItem, over: Partial<ExistingItem> = {}): ExistingItem => {
  const f = rentalItemFields(item, "2026-12-01T01:00:00.000Z");
  return { id: 9, itemCode: f.itemCode, itemName: f.itemName, itemGroup: RENTAL_GROUP, description: f.description, specification: f.specification, status: f.status, ictaRental: f.ictaRental, ...over };
};

describe("ICTA 租借用品 → ERP 用品器材", () => {
  it("規格摘要：人數｜時間｜年齡｜類型", () => {
    expect(rentalSpecification(remote())).toBe("3–4 人｜60–90 分鐘｜10+｜策略");
    expect(rentalSpecification(remote({ specs: { min_players: 2, max_players: 2 }, gameTypes: [] }))).toBe("2 人");
    expect(rentalSpecification(remote({ specs: {}, gameTypes: [] }))).toBe("");
  });

  it("只有已報廢的在 ERP 停用；暫停借用、補件用還是啟用", () => {
    expect(rentalItemFields(remote({ status: "retired" }), NOW).status).toBe("Inactive");
    // ICTA 只要不是可租借，active 就是 false；暫停借用、補件用在 ERP 仍然啟用
    expect(rentalItemFields(remote({ status: "paused", active: false }), NOW).status).toBe("Active");
    expect(rentalItemFields(remote({ status: "spare", active: false }), NOW).status).toBe("Active");
    expect(rentalItemFields(remote({ status: "retired", active: false }), NOW).status).toBe("Inactive");
  });

  it("圖片只收 https 網址", () => {
    expect(rentalItemFields(remote({ imageUrl: "javascript:alert(1)" }), NOW).ictaRental.imageUrl).toBe("");
    expect(rentalItemFields(remote(), NOW).ictaRental.imageUrl).toBe("https://cdn.example/a.jpg");
  });

  it("新的建立、沒變的不動、重拉不重複", () => {
    const first = planRentalPull([remote(), remote({ code: "BG-002-A", name: "璀璨寶石" })], [], NOW);
    expect(first.create.map((c) => c.itemCode)).toEqual(["BG-001-A", "BG-002-A"]);
    const again = planRentalPull([remote()], [existingFrom(remote())], NOW);
    expect(again).toMatchObject({ create: [], update: [], unchanged: 1, skipped: [], missing: [], push: { create: [], update: [] } });
  });

  it("名稱、狀態、誰借走有變就更新，並說出變了什麼", () => {
    const holder = { orderId: 7, name: "王小明", role: "teacher", borrowDate: "2026-11-28", dueDate: "2026-12-05", quantity: 1, overdue: false };
    const plan = planRentalPull([remote({ name: "卡坦島（新版）", status: "paused", statusLabel: "暫停借用", borrowedQuantity: 1, holders: [holder] })], [existingFrom(remote())], NOW);
    expect(plan.update).toHaveLength(1);
    expect(plan.update[0].id).toBe(9);
    expect(plan.update[0].changes).toEqual(["名稱", "狀態：暫停借用", "誰借走", "數量"]);
    expect(plan.update[0].fields.ictaRental.holders[0].name).toBe("王小明");
  });

  it("品號被別的分類用掉就不動它", () => {
    const plan = planRentalPull([remote()], [existingFrom(remote(), { itemGroup: "桌遊商品", itemName: "卡坦島（販售）", ictaRental: null })], NOW);
    expect(plan.create).toEqual([]);
    expect(plan.update).toEqual([]);
    expect(plan.skipped[0]).toContain("桌遊商品");
  });

  it("沒有代碼、重複代碼會跳過並說明；ICTA 已經沒有的只提醒不刪", () => {
    const plan = planRentalPull([remote({ code: "" }), remote(), remote()], [existingFrom(remote({ code: "OLD-1", name: "舊桌遊" }), { id: 3 })], NOW);
    expect(plan.create).toHaveLength(1);
    expect(plan.skipped).toHaveLength(2);
    expect(plan.missing).toEqual([{ id: 3, itemCode: "OLD-1", itemName: "舊桌遊" }]);
  });

  it("雙向：只有 ERP 改過內容就推到 ICTA，ERP 的內容留著", () => {
    const plan = planRentalPull([remote()], [existingFrom(remote(), { itemName: "卡坦島（公司版）" })], NOW);
    expect(plan.push.update).toEqual([{ code: "BG-001-A", name: "卡坦島（公司版）", description: "經典策略" }]);
    expect(plan.update[0].fields.itemName).toBe("卡坦島（公司版）");
    expect(plan.update[0].fields.ictaRental.base).toEqual({ name: "卡坦島（公司版）", description: "經典策略" });
    expect(plan.update[0].changes).toEqual(["內容推到 ICTA PRO"]);
  });

  it("雙向：只有 ICTA 改過就拉回來；兩邊都改過以 ICTA 為準並說明", () => {
    const pulled = planRentalPull([remote({ description: "新版說明" })], [existingFrom(remote())], NOW);
    expect(pulled.push.update).toEqual([]);
    expect(pulled.update[0].fields.description).toBe("新版說明");
    const both = planRentalPull([remote({ name: "卡坦島 2" })], [existingFrom(remote(), { itemName: "卡坦島（公司版）" })], NOW);
    expect(both.push.update).toEqual([]);
    expect(both.update[0].fields.itemName).toBe("卡坦島 2");
    expect(both.update[0].changes).toContain("兩邊都改過，以 ICTA PRO 為準");
  });

  it("ERP 自己建的用品器材推到 ICTA；品號不合規的、停用的、別的分類不推", () => {
    const mine = (over: Partial<ExistingItem>): ExistingItem => ({ id: 1, itemCode: "NEW-1", itemName: "新桌遊", itemGroup: RENTAL_GROUP, description: null, specification: null, status: "Active", ictaRental: null, ...over });
    const plan = planRentalPull([], [mine({}), mine({ id: 2, itemCode: "BAD CODE", itemName: "壞品號" }), mine({ id: 3, itemCode: "OFF-1", status: "Inactive" }), mine({ id: 4, itemCode: "SALE-1", itemGroup: "桌遊商品" })], NOW);
    expect(plan.push.create).toEqual([{ id: 1, code: "NEW-1", name: "新桌遊", description: "", quantity: 1 }]);
    expect(plan.skipped).toHaveLength(1);
    expect(plan.missing).toEqual([]);
    expect(pushedRentalInfo(plan.push.create[0], NOW)).toMatchObject({ status: "review", statusLabel: "待確認", quantity: 1, base: { name: "新桌遊", description: "" } });
  });

  it("資產的位置欄：寫誰借走；沒人借寫租借狀態", () => {
    expect(rentalLocation(rentalItemFields(remote({ status: "paused", statusLabel: "暫停借用" }), NOW).ictaRental)).toBe("ICTA PRO：暫停借用");
    const held = rentalItemFields(remote({ holders: [{ orderId: 1, name: "王小明", role: "", borrowDate: "2026-11-30", dueDate: "2026-12-10", quantity: 1, overdue: false }] }), NOW).ictaRental;
    expect(rentalLocation(held)).toBe("借出：王小明（應還 2026-12-10）");
    const late = rentalItemFields(remote({ holders: [{ orderId: 1, name: "", role: "", borrowDate: "2026-11-01", dueDate: "2026-11-10", quantity: 1, overdue: true }] }), NOW).ictaRental;
    expect(rentalLocation(late)).toBe("逾期未還：（沒有姓名）（應還 2026-11-10）");
  });

  it("借出清單：逾期排前面", () => {
    const a = rentalItemFields(remote({ holders: [{ orderId: 1, name: "甲", role: "", borrowDate: "2026-11-30", dueDate: "2026-12-10", quantity: 1, overdue: false }] }), NOW);
    const b = rentalItemFields(remote({ code: "BG-002-A", name: "璀璨寶石", holders: [{ orderId: 2, name: "乙", role: "", borrowDate: "2026-11-10", dueDate: "2026-11-20", quantity: 1, overdue: true }] }), NOW);
    const list = rentalHolderList([{ itemCode: a.itemCode, itemName: a.itemName, ictaRental: a.ictaRental }, { itemCode: b.itemCode, itemName: b.itemName, ictaRental: b.ictaRental }, { itemCode: "X", itemName: "無", ictaRental: null }]);
    expect(list.map((h) => h.name)).toEqual(["乙", "甲"]);
    expect(list[0]).toMatchObject({ itemCode: "BG-002-A", overdue: true });
  });
});
