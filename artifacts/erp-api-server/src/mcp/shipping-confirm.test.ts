import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 七期網站：AI 出貨要先預覽、使用者確認後才扣庫存；這裡驗確認碼綁得住內容
vi.mock("@workspace/erp-db", () => ({ db: {}, currentTenantId: () => 1, customersTable: {}, salesOrdersTable: {} }));
vi.mock("./bank-tools", () => ({ callErp: vi.fn() }));

const { shipConfirmCode, shipConfirmValid } = await import("./shipping-tools");

const target = { salesOrderId: 7, warehouseId: null, deliveryDate: "2026-12-15", lines: [{ itemId: 3, itemName: "A", quantity: 2 }, { itemId: 4, itemName: "B", quantity: 30 }] };

describe("ship_sales_order confirm code", () => {
  beforeEach(() => { vi.stubEnv("SESSION_SECRET", "test-only-secret"); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("accepts the same content before expiry, in any line order", () => {
    const code = shipConfirmCode(1, target, 2_000);
    expect(shipConfirmValid(1, target, code, 1_000)).toBe(true);
    expect(shipConfirmValid(1, { ...target, lines: [...target.lines].reverse() }, code, 1_000)).toBe(true);
  });
  it("rejects expiry, another company, and any changed content", () => {
    const code = shipConfirmCode(1, target, 2_000);
    expect(shipConfirmValid(1, target, code, 3_000)).toBe(false);
    expect(shipConfirmValid(2, target, code, 1_000)).toBe(false);
    expect(shipConfirmValid(1, { ...target, salesOrderId: 8 }, code, 1_000)).toBe(false);
    expect(shipConfirmValid(1, { ...target, warehouseId: 5 }, code, 1_000)).toBe(false);
    expect(shipConfirmValid(1, { ...target, deliveryDate: "2026-12-16" }, code, 1_000)).toBe(false);
    expect(shipConfirmValid(1, { ...target, lines: [{ itemId: 3, itemName: "A", quantity: 1 }, target.lines[1]] }, code, 1_000)).toBe(false);
    expect(shipConfirmValid(1, target, "9999999999999.deadbeef", 1_000)).toBe(false);
    expect(shipConfirmValid(1, target, "garbage", 1_000)).toBe(false);
  });
});
