import { describe, it, expect } from "vitest";
import { planTeacherRoster } from "../teacher-roster-plan";

const existing = [
  { id: 1, teacherId: "ICTA-1", name: "葉柏廷老師", phone: null, bankAccountNumber: null },
  { id: 2, teacherId: "ICTA-2", name: "林思婷", phone: "0911", bankAccountNumber: "012-345-678901", bankName: "國泰" },
  { id: 3, teacherId: "ICTA-3", name: "鄭安廷", bankAccountNumber: "111122223333" },
  { id: 4, teacherId: "ICTA-4", name: "鄭安廷 Andy", bankAccountNumber: null },
  { id: 5, teacherId: "T0009", name: "舊名字", idNumber: null },
  { id: 6, teacherId: "ICTA-6", name: "Joyce", idNumber: "a123456789" },
  { id: 7, teacherId: "ICTA-7", name: "陳美" },
];

describe("匯入老師清冊", () => {
  it("對不上的新增，編號用清冊的人員編號", () => {
    const plan = planTeacherRoster([{ teacherId: " T0100 ", name: "王小明 ", phone: "0922", bankAccountNumber: "0001 2345 6789" }], existing);
    expect(plan.create).toEqual([{ teacherId: "T0100", name: "王小明", phone: "0922", bankAccountNumber: "0001 2345 6789" }]);
    expect(plan.fill).toEqual([]);
  });

  it("中文姓名出現在 ERP 的暱稱裡也算同一位，只補空著的欄位", () => {
    const plan = planTeacherRoster([{ teacherId: "T0001", name: "葉柏廷", phone: "0933", bankName: "013國泰", bankAccountNumber: "069506174813" }], existing);
    expect(plan.create).toEqual([]);
    expect(plan.fill).toEqual([{ id: 1, name: "葉柏廷老師", set: { phone: "0933", bankName: "013國泰", bankAccountNumber: "069506174813" }, filled: ["電話", "銀行", "銀行帳號"] }]);
  });

  it("已經填的不蓋掉；ERP 有帳號時銀行四欄都不動，帳號不同列出來", () => {
    const same = planTeacherRoster([{ teacherId: "T0002", name: "林思婷", phone: "0999", email: "a@b.c", bankBranch: "三重", bankAccountNumber: "0012345678901" }], existing);
    expect(same.fill).toEqual([{ id: 2, name: "林思婷", set: { email: "a@b.c" }, filled: ["信箱"] }]);
    expect(same.bankDiffers).toEqual([]);
    const differs = planTeacherRoster([{ teacherId: "T0002", name: "林思婷", bankAccountNumber: "999988887777" }], existing);
    expect(differs.bankDiffers).toEqual(["林思婷"]);
    expect(differs.fill).toEqual([]);
  });

  it("一位清冊老師對到兩位 ERP 老師時不動；整段相同的優先", () => {
    const plan = planTeacherRoster([{ teacherId: "T0003", name: "鄭安廷", phone: "0900" }], existing);
    expect(plan.fill).toEqual([{ id: 3, name: "鄭安廷", set: { phone: "0900" }, filled: ["電話"] }]);
    const two = planTeacherRoster([{ teacherId: "T0003", name: "鄭安廷", phone: "0900" }], existing.filter((t) => t.id !== 3).concat([{ id: 8, teacherId: "ICTA-8", name: "鄭安廷（老闆）" }]));
    expect(two.fill).toEqual([]);
    expect(two.ambiguous).toHaveLength(1);
  });

  it("人員編號、身分證字號相同的優先於姓名", () => {
    const plan = planTeacherRoster([
      { teacherId: "T0009", name: "新名字", phone: "0911" },
      { teacherId: "T0010", name: "王郁婷", idNumber: "A123456789", phone: "0955" },
    ], existing);
    expect(plan.fill.map((f) => f.id)).toEqual([5, 6]);
    expect(plan.create).toEqual([]);
  });

  it("兩位清冊老師對到同一位、兩個字的姓名不做部分比對", () => {
    const dup = planTeacherRoster([{ teacherId: "T1", name: "葉柏廷" }, { teacherId: "T2", name: "葉柏廷" }], existing);
    expect(dup.fill).toEqual([]);
    expect(dup.ambiguous).toHaveLength(2);
    const short = planTeacherRoster([{ teacherId: "T3", name: "美" }], existing);
    expect(short.create).toHaveLength(1);
  });

  it("沒有編號或姓名、編號重複的略過；帳號欄不是帳號的不匯入帳號", () => {
    const plan = planTeacherRoster([
      { teacherId: "", name: "學歷列" }, { teacherId: "T5", name: "" },
      { teacherId: "T6", name: "郭宇晨", bankAccountNumber: "同配偶", bankName: "700中華郵政" },
      { teacherId: "T6", name: "重複" },
    ], existing);
    expect(plan.skippedRows).toBe(3);
    expect(plan.badAccount).toEqual(["郭宇晨"]);
    expect(plan.create).toEqual([{ teacherId: "T6", name: "郭宇晨", bankName: "700中華郵政" }]);
  });
});
