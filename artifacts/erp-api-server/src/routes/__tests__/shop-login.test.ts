import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
const mocks = vi.hoisted(() => ({ query: vi.fn(), identity: vi.fn(), provision: vi.fn() }));
vi.mock("@workspace/erp-db", () => ({ pool: { query: mocks.query } }));
vi.mock("../../lib/shop-identity", () => ({ shopIdentity: mocks.identity }));
vi.mock("../../lib/auth", () => ({ hashPassword: async () => "random-password-hash" }));
vi.mock("../../lib/tenant-provision", () => ({ provisionTenant: mocks.provision }));
vi.mock("../../middleware/rate-limit", () => ({ loginRateLimit: (_q: any, _r: any, next: any) => next() }));
import shopLogin from "../shop-login";
import signup from "../signup";
import { validateShopSession } from "../../middleware/shop-session";

describe("shop owner bridge", () => {
  let server: Server; let base: string;
  beforeAll(async () => {
    const app = express(); app.use(express.json());
    app.use((req, _res, next) => {
      (req as any).session = { regenerate: (cb: any) => cb(), save: (cb: any) => cb() };
      next();
    });
    app.use(shopLogin, signup);
    server = await new Promise<Server>(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    base = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));
  beforeEach(() => { vi.resetAllMocks(); mocks.identity.mockResolvedValue({ id: 8, username: "shopadmin", name: "Admin", email: null }); });
  const post = (path: string, body = {}) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("rejects non-admin shop identities before any ERP writes", async () => {
    mocks.identity.mockResolvedValue(null);
    expect((await post("/public/shop-login")).status).toBe(401);
    expect((await post("/public/signup")).status).toBe(403);
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.provision).not.toHaveBeenCalled();
  });
  it("guides a shop admin to first setup without creating a company", async () => {
    mocks.query.mockResolvedValue({ rows: [] });
    expect(await (await post("/public/shop-login")).json()).toMatchObject({ needsSetup: true, shopAdmin: { username: "shopadmin" } });
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });
  it("never picks a company when multiple companies exist", async () => {
    mocks.query.mockResolvedValue({ rows: [{ id: 1 }, { id: 2 }] });
    expect((await post("/public/shop-login")).status).toBe(409);
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });
  it("creates an owner, ignoring attacker-supplied role and tenant", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 7, company_code: "12345678" }] })
      .mockResolvedValueOnce({ rows: [{ id: 20, tenant_id: 7, username: "linked", display_name: "Admin", role: "owner", is_active: true }] });
    const res = await post("/public/shop-login", { role: "super_admin", tenantId: 99 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ user: { role: "owner", tenantId: 7 } });
    expect(mocks.query.mock.calls[1][1][4]).toBe(8);
  });
  it.each([
    { role: "owner", is_active: false, tenant_id: 7 },
    { role: "admin", is_active: true, tenant_id: 7 },
    { role: "owner", is_active: true, tenant_id: 9 },
  ])("does not elevate or reactivate a changed ERP account", async row => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 7 }] }).mockResolvedValueOnce({ rows: [row] });
    expect((await post("/public/shop-login")).status).toBe(403);
  });
  it("first setup links the server-verified shop member with single-company protection", async () => {
    mocks.query.mockResolvedValue({ rows: [] });
    mocks.provision.mockResolvedValue({ tenant: { id: 7, companyCode: "12345678" }, adminUserId: 20 });
    const res = await post("/public/signup", { companyName: "Test", companyCode: "12345678", contactEmail: "test@example.com", shopMemberId: 99, role: "super_admin" });
    expect(res.status).toBe(201);
    expect(mocks.provision).toHaveBeenCalledWith(expect.objectContaining({ shopMemberId: 8, singleCompany: true }));
  });
  it("refuses a second first-time setup", async () => {
    mocks.query.mockResolvedValue({ rows: [{ id: 7 }] });
    expect((await post("/public/signup")).status).toBe(403);
    expect(mocks.provision).not.toHaveBeenCalled();
  });
  it("invalidates a linked ERP session when the shop session expires", async () => {
    mocks.identity.mockResolvedValue(null); mocks.query.mockResolvedValue({ rows: [] });
    const destroy = vi.fn((cb: any) => cb());
    const req = { session: { shopMemberId: 8, user: { id: 20, tenantId: 7 }, destroy } };
    const res: any = { clearCookie: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();
    await validateShopSession(req as any, res, next);
    expect(destroy).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401); expect(next).not.toHaveBeenCalled();
  });
});
