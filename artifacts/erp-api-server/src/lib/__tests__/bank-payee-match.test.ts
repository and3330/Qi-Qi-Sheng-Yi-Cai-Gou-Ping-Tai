import { describe, it, expect } from "vitest";
import { buildTeacherMatcher, buildPartyMatcher } from "../bank-payee-match";

const teachers = [
  { id: 1, name: "王小明", bankAccountName: "王小明", bankAccountNumber: "012-34-567890-1" },
  { id: 2, name: "陳 美", bankAccountName: null, bankAccountNumber: null },
  { id: 3, name: "林志豪", bankAccountName: "林志豪", bankAccountNumber: "0000987654321098" },
  { id: 4, name: "張雅婷", bankAccountName: null, bankAccountNumber: "" },
  { id: 5, name: "張雅婷", bankAccountName: null, bankAccountNumber: "5555666677" },
  { id: 6, name: "李大同", bankAccountName: "大同工作室", bankAccountNumber: "123" },
];
const match = buildTeacherMatcher(teachers);

describe("銀行明細認老師", () => {
  it("帳號相符就認得出來，不看前面的 0 和橫線", () => {
    expect(match("某某 0000012345678901")).toMatchObject({ teacher: { id: 1, name: "王小明" }, by: "account" });
    expect(match("代課費 987654321098")).toMatchObject({ teacher: { id: 3 }, by: "account" });
  });

  it("帳號優先於戶名", () => {
    expect(match("林志豪 0000012345678901")).toMatchObject({ teacher: { id: 1 }, by: "account" });
  });

  it("帳號比不到時用戶名：整段相同", () => {
    expect(match("林志豪 0003199700000000")).toMatchObject({ teacher: { id: 3 }, by: "name" });
    expect(match("陳美")).toMatchObject({ teacher: { id: 2 }, by: "name" });
    expect(match("大同工作室 0001112223334445")).toMatchObject({ teacher: { id: 6 }, by: "name" });
  });

  it("三個字以上的姓名出現在備註裡也算，兩個字的不算", () => {
    expect(match("11月代課費王小明")).toMatchObject({ teacher: { id: 1 }, by: "name" });
    expect(match("陳美企業社 0003199700000000")).toBeNull();
  });

  it("同名兩位不自動認，列出候選", () => {
    const hit = match("張雅婷 0003199700000000");
    expect(hit?.teacher).toBeNull();
    expect(hit?.candidates.map((c) => c.id)).toEqual([4, 5]);
  });

  it("同名但帳號相符就認得出是哪一位", () => {
    expect(match("張雅婷 0000005555666677")).toMatchObject({ teacher: { id: 5 }, by: "account" });
  });

  it("太短的帳號不拿來比，沒有對方資料回 null", () => {
    expect(match("某公司 00000123")).toBeNull();
    expect(match(null)).toBeNull();
    expect(match("  ")).toBeNull();
    expect(match("綠界科技股份有限公司 8071262")).toBeNull();
  });
});

describe("銀行明細認客戶／廠商", () => {
  const match = buildPartyMatcher([
    { id: 1, name: "大同股份有限公司", shortName: "大同" },
    { id: 2, name: "大同世界科技股份有限公司", shortName: null },
    { id: 3, name: "王明", shortName: null },
    { id: 4, name: "好學文教有限公司", shortName: "好學" },
    { id: 5, name: "好學文教有限公司", shortName: "好學二店" },
  ]);

  it("全名、去掉公司字尾的名字出現在明細裡就認得", () => {
    expect(match("大同股份有限公司 0001234567890123")).toEqual({ id: 1, name: "大同股份有限公司" });
    expect(match("大同世界科技 0001234567890123")).toEqual({ id: 2, name: "大同世界科技股份有限公司" });
  });

  it("名字比較長的優先；兩個字的簡稱要整段相同", () => {
    expect(match("大同世界科技股份有限公司")).toMatchObject({ id: 2 });
    expect(match("大同")).toMatchObject({ id: 1 });
    expect(match("王明企業社 0001234567890123")).toBeNull();
  });

  it("同名兩家不猜；第一段文字認不到再看下一段", () => {
    expect(match("好學文教有限公司")).toBeNull();
    expect(match(null, "11月貨款 大同股份有限公司")).toMatchObject({ id: 1 });
    expect(match("", null)).toBeNull();
  });
});
