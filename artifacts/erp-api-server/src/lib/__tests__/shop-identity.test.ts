import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@workspace/erp-db", () => ({ pool: { query: mocks.query } }));
import { shopIdentity } from "../shop-identity";

describe("shop identity verification", () => {
  beforeEach(() => { vi.resetAllMocks(); vi.stubEnv("SESSION_SECRET", "isolated-test-secret"); });
  it.each([undefined, "unsigned", "s:forged.signature"])("rejects missing/unsigned/forged cookies: %s", async raw => {
    expect(await shopIdentity({ cookies: { "connect.sid": raw } } as any)).toBeNull();
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it("queries only a live session and active shop admin after signature verification", async () => {
    const sid = "test-session";
    const signature = createHmac("sha256", "isolated-test-secret").update(sid).digest("base64").replace(/=+$/, "");
    mocks.query.mockResolvedValue({ rows: [{ id: 4, username: "test" }] });
    expect(await shopIdentity({ cookies: { "connect.sid": `s:${sid}.${signature}` } } as any)).toMatchObject({ id: 4 });
    expect(mocks.query.mock.calls[0][1]).toEqual([sid]);
    expect(mocks.query.mock.calls[0][0]).toContain("s.expire > now()");
    expect(mocks.query.mock.calls[0][0]).toContain("m.is_active = true AND m.role = 'admin'");
  });
});
