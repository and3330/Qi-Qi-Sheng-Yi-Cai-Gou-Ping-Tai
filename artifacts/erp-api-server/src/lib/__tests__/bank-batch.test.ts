import { describe, expect, it } from "vitest";
import { BANK_LINE_BYTES, employeeBankFields, bankBatchFile, bankBatchLine, big5ByteLength, buildBankBatch, payerProblem, toHalfWidth, truncateBig5, unsupportedChars, type BankBatchItem } from "../bank-batch";

const payer = { bankCode: "0130017", accountNumber: "001234567890", taxId: "12345678", accountName: "測試股份有限公司" };
const opts = { feeMode: "15" as const, notify: false, merge: false };
const item = (over: Partial<BankBatchItem> = {}): BankBatchItem => ({ ref: "SF-1", payeeName: "王小明", bankCode: "0040037", accountNumber: "12345678901234", taxId: "A123456789", email: "a@example.com", amount: 10000, memo: "SF-1 服務費", ...over });

describe("Big5 長度", () => {
  it("中文字算 2 個位元組、英數算 1 個", () => {
    expect(big5ByteLength("王小明")).toBe(6);
    expect(big5ByteLength("ABC123")).toBe(6);
    expect(big5ByteLength("王A")).toBe(3);
  });
  it("截斷不會切到半個中文字", () => {
    expect(truncateBig5("王小明", 5)).toBe("王小");
    expect(truncateBig5("A王小明", 5)).toBe("A王小");
  });
  it("找出網銀寫不出來的字", () => {
    expect(unsupportedChars("王小明")).toEqual([]);
    expect(unsupportedChars("张三😀")).toEqual(["张", "😀"]);
  });
  it("全形英數轉半形", () => expect(toHalfWidth(" １２３ＡＢ ")).toBe("123AB"));
});

describe("buildBankBatch", () => {
  it("資料齊全的進檔案，帳號裡的連字號會拿掉", () => {
    const { rows, problems, total } = buildBankBatch([item({ accountNumber: "123-456-789012" })], opts);
    expect(problems).toEqual([]);
    expect(rows[0]).toMatchObject({ bankCode: "0040037", accountNumber: "123456789012", name: "王小明", amount: 10000, notify: "0", email: "", feeMode: "15" });
    expect(total).toBe(10000);
  });
  it("缺銀行代碼或帳號的不進檔案，並說明原因", () => {
    const { rows, problems } = buildBankBatch([item({ bankCode: "", accountNumber: null }), item({ ref: "SF-2", bankCode: "004" })], opts);
    expect(rows).toEqual([]);
    expect(problems[0].reasons).toEqual(["沒有銀行通匯代碼", "沒有銀行帳號"]);
    expect(problems[1].reasons).toEqual(["銀行通匯代碼要 7 碼（銀行 3 碼＋分行 4 碼）"]);
  });
  it("金額有小數、是 0、戶名有難字都擋下來", () => {
    const { problems } = buildBankBatch([item({ amount: 100.5 }), item({ amount: 0 }), item({ payeeName: "张三" })], opts);
    expect(problems.map(p => p.reasons[0])).toEqual(["金額有小數，網銀只收整數元", "沒有要付的金額", "戶名有網銀不接受的字：张"]);
  });
  it("要通知時才帶 e-mail，沒有 e-mail 的那筆不通知", () => {
    const { rows } = buildBankBatch([item(), item({ ref: "SF-2", accountNumber: "999", email: "" })], { ...opts, notify: true });
    expect(rows.map(r => [r.notify, r.email])).toEqual([["1", "a@example.com"], ["0", ""]]);
  });
  it("合併：同一個帳戶的幾張單變成一筆", () => {
    const { rows, total } = buildBankBatch([item(), item({ ref: "SF-2", amount: 500, memo: "SF-2" }), item({ ref: "SF-3", accountNumber: "777" })], { ...opts, merge: true });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ amount: 10500, refs: ["SF-1", "SF-2"], memo: "SF-1 服務費 SF-2" });
    expect(total).toBe(20500);
  });
  it("備註超過 50 個位元組會截斷", () => {
    const { rows } = buildBankBatch([item({ memo: "服".repeat(40) })], opts);
    expect(big5ByteLength(rows[0].memo)).toBe(50);
  });
});

describe("檔案內容", () => {
  const { rows } = buildBankBatch([item()], opts);
  it("每一行的位置和銀行工具的巨集一樣", () => {
    const line = bankBatchLine(payer, rows[0], "20261215");
    expect(big5ByteLength(line)).toBe(BANK_LINE_BYTES);
    expect(line.slice(0, 30)).toBe("0        20261215SPU          ");
    expect(line.slice(30, 37)).toBe("0130017");
    expect(line.slice(37, 53)).toBe("001234567890    ");
    expect(line.slice(53, 63)).toBe("12345678  ");
    expect(line).toContain("TWD+00000001000000" + "0040037" + "12345678901234  " + "A123456789" + "王小明");
    expect(line.endsWith("0" + " ".repeat(50) + "15" + "0000" + "SF-1 服務費" + " ".repeat(39))).toBe(true);
  });
  it("檔案是 Big5、每行 361 個位元組加 CRLF", () => {
    const file = bankBatchFile(payer, [rows[0], rows[0]], "20261215");
    expect(file.length).toBe((BANK_LINE_BYTES + 2) * 2);
    expect([file[361], file[362]]).toEqual([0x0d, 0x0a]);
    expect(new TextDecoder("big5").decode(file).split("\r\n")[0]).toBe(bankBatchLine(payer, rows[0], "20261215"));
    // 「測」的 Big5 是 B4 FA
    expect([file[63], file[64]]).toEqual([0xb4, 0xfa]);
  });
  it("付款帳戶不對、日期不對、沒有資料都不產生檔案", () => {
    expect(() => bankBatchFile({ ...payer, accountNumber: "123" }, rows, "20261215")).toThrow("付款帳號要 12 碼數字");
    expect(() => bankBatchFile(payer, rows, "2026-12-15")).toThrow("預定交易日期");
    expect(() => bankBatchFile(payer, [], "20261215")).toThrow("沒有可以匯出的資料");
  });
  it("payerProblem 檢查通匯代碼與統編", () => {
    expect(payerProblem(payer)).toBeNull();
    expect(payerProblem({ ...payer, bankCode: "013" })).toContain("7 碼");
    expect(payerProblem({ ...payer, taxId: "1234" })).toContain("統編");
  });
});

describe("employeeBankFields", () => {
  it("整理成純數字，留空就是清掉", () => {
    expect(employeeBankFields({ bankName: " 國泰世華 ", bankCode: "013-0017", bankAccountNumber: "001 234 567 890", bankAccountName: "王小明" }))
      .toEqual({ bankName: "國泰世華", bankCode: "0130017", bankAccountNumber: "001234567890", bankAccountName: "王小明" });
    expect(employeeBankFields({ bankCode: "", bankAccountNumber: "" })).toEqual({ bankCode: null, bankAccountNumber: null });
    expect(employeeBankFields({})).toEqual({});
  });
  it("格式不對會說原因", () => {
    expect(employeeBankFields({ bankCode: "013" })).toContain("7 碼");
    expect(employeeBankFields({ bankAccountNumber: "12ab" })).toContain("只能是數字");
    expect(employeeBankFields({ bankAccountName: "张三" })).toContain("张");
  });
});
