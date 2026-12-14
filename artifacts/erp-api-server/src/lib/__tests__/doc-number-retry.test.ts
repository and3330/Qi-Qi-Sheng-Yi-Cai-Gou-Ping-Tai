import { describe, expect, it } from "vitest";
import { retryOnDuplicateNumber } from "../doc-number";

const duplicate = () => Object.assign(new Error("wrapped"), { cause: { code: "23505" } });

describe("retryOnDuplicateNumber", () => {
  it("編號重複時重新取號再寫一次", async () => {
    let calls = 0;
    const result = await retryOnDuplicateNumber(async () => { calls++; if (calls < 3) throw duplicate(); return "SO-202701-0003"; });
    expect(result).toBe("SO-202701-0003");
    expect(calls).toBe(3);
  });
  it("其他錯誤不重試", async () => {
    let calls = 0;
    await expect(retryOnDuplicateNumber(async () => { calls++; throw new Error("別的錯"); })).rejects.toThrow("別的錯");
    expect(calls).toBe(1);
  });
  it("一直重複就放棄並把錯誤丟出去", async () => {
    let calls = 0;
    await expect(retryOnDuplicateNumber(async () => { calls++; throw duplicate(); }, 3)).rejects.toThrow("wrapped");
    expect(calls).toBe(3);
  });
});
