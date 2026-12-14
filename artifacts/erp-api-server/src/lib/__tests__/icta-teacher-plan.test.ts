import { describe, expect, it } from "vitest";
import { planTeacherSync, teacherFields, teacherNameKey, type ExistingTeacher, type RemoteTeacher } from "../icta-teacher-plan";

const remote = (over: Partial<RemoteTeacher> = {}): RemoteTeacher => ({ id: 12, name: "王小明", regions: ["台北", "新北"], teachingTypes: ["桌遊"], specializations: ["魔術", "桌遊"], experienceYears: 5, ...over });
const local = (over: Partial<ExistingTeacher> = {}): ExistingTeacher => ({ id: 1, teacherId: "T001", name: "王小明", skills: null, preferredArea: null, teachingExperience: null, status: "Active", ...over });

describe("ICTA 講師清單 ↔ ERP 老師清單（以姓名比對）", () => {
  it("姓名去掉空白再比", () => {
    expect(teacherNameKey(" 王 小明 ")).toBe(teacherNameKey("王小明"));
    expect(teacherNameKey("Amy Lin")).toBe("amylin");
  });

  it("ICTA 的資料整理成 ERP 欄位", () => {
    expect(teacherFields(remote())).toEqual({ teacherId: "ICTA-12", name: "王小明", skills: "魔術、桌遊", preferredArea: "台北、新北", teachingExperience: "5 年", bankName: "", bankBranch: "", bankAccountName: "", bankAccountNumber: "" });
    expect(teacherFields(remote({ experienceYears: null, regions: null })).teachingExperience).toBe("");
  });

  it("ERP 沒有的建立；兩邊都有的只補空白欄位，已經填的不蓋", () => {
    const plan = planTeacherSync([remote(), remote({ id: 13, name: "李大華" })], [local({ skills: "氣球", name: "王 小明" })]);
    expect(plan.create.map((c) => c.name)).toEqual(["李大華"]);
    expect(plan.matched).toBe(1);
    expect(plan.fill).toEqual([{ id: 1, name: "王 小明", set: { preferredArea: "台北、新北", teachingExperience: "5 年" }, filled: ["偏好地區", "教學經歷"] }]);
  });

  it("銀行帳戶：新建的直接帶入；ERP 空著的補上", () => {
    const bank = { bankName: "台灣銀行", branchCode: "0040037", accountName: "王小明", accountNumber: "123-456" };
    const created = planTeacherSync([remote({ bank })], []);
    expect(created.create[0]).toMatchObject({ bankName: "台灣銀行", bankBranch: "0040037", bankAccountName: "王小明", bankAccountNumber: "123-456" });
    const filled = planTeacherSync([remote({ bank })], [local({ skills: "a", preferredArea: "b", teachingExperience: "c" })]);
    expect(filled.fill).toEqual([{ id: 1, name: "王小明", set: { bankName: "台灣銀行", bankBranch: "0040037", bankAccountName: "王小明", bankAccountNumber: "123-456" }, filled: ["銀行", "分行", "戶頭名稱", "銀行帳號"] }]);
    expect(filled.bankDiffers).toEqual([]);
  });

  it("銀行帳戶：ERP 已經有帳號就不動；帳號不一樣的只列姓名", () => {
    const bank = { bankName: "台灣銀行", branchCode: "0040037", accountName: "王小明", accountNumber: "123-456" };
    const full = { skills: "a", preferredArea: "b", teachingExperience: "c" };
    const same = planTeacherSync([remote({ bank })], [local({ ...full, bankAccountNumber: "123 456" })]);
    expect(same.fill).toEqual([]);
    expect(same.bankDiffers).toEqual([]);
    const differs = planTeacherSync([remote({ bank })], [local({ ...full, bankName: "玉山", bankAccountNumber: "999" })]);
    expect(differs.fill).toEqual([]);
    expect(differs.bankDiffers).toEqual(["王小明"]);
    // ICTA 沒填銀行：什麼都不做
    expect(planTeacherSync([remote({ bank: null })], [local(full)])).toMatchObject({ fill: [], bankDiffers: [] });
  });

  it("都填好了就不用動", () => {
    const plan = planTeacherSync([remote()], [local({ skills: "a", preferredArea: "b", teachingExperience: "c" })]);
    expect(plan).toMatchObject({ create: [], fill: [], matched: 1, ambiguous: [], onlyInErp: [] });
  });

  it("同名兩位以上不動，列出來", () => {
    const twoRemote = planTeacherSync([remote(), remote({ id: 99 })], [local()]);
    expect(twoRemote.matched).toBe(0);
    expect(twoRemote.ambiguous[0]).toContain("ICTA PRO 有 2 位同名");
    const twoLocal = planTeacherSync([remote()], [local(), local({ id: 2, teacherId: "T002" })]);
    expect(twoLocal.create).toEqual([]);
    expect(twoLocal.ambiguous[0]).toContain("ERP 有 2 位同名");
  });

  it("ERP 有、ICTA 沒有的只列出來（停用的不列）；沒有姓名的略過", () => {
    const plan = planTeacherSync([remote({ name: "未知" }), remote({ id: 5, name: "" })], [local({ name: "陳老師" }), local({ id: 2, teacherId: "T002", name: "已離開", status: "Inactive" })]);
    expect(plan.create).toEqual([]);
    expect(plan.onlyInErp).toEqual([{ id: 1, teacherId: "T001", name: "陳老師" }]);
  });

  it("編號撞到別人就不建立", () => {
    const plan = planTeacherSync([remote()], [local({ name: "別人", teacherId: "ICTA-12" })]);
    expect(plan.create).toEqual([]);
    expect(plan.ambiguous[0]).toContain("ICTA-12");
  });
});
