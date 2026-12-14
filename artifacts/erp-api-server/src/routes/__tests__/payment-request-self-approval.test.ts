import { describe, expect, it } from "vitest";

import { selfApprovalBlocked } from "../../lib/self-approval";

describe("付款申請不能自己核准自己", () => {
  it("財務、主管核准自己送的申請會被擋", () => {
    expect(selfApprovalBlocked("finance_admin", "amy", "amy")).toBe(true);
    expect(selfApprovalBlocked("manager", "Amy ", "amy")).toBe(true);
  });
  it("核准別人送的可以", () => {
    expect(selfApprovalBlocked("finance_admin", "amy", "bob")).toBe(false);
  });
  it("老闆、系統管理員、平台管理員例外", () => {
    for (const role of ["owner", "admin", "super_admin"]) expect(selfApprovalBlocked(role, "amy", "amy")).toBe(false);
  });
});
