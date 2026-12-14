import { describe, expect, it, vi } from "vitest";

vi.mock("../object-storage", () => ({ objectStorageClient: {}, objectStorageBucketId: "", privateObjectDir: "/private" }));
vi.mock("@workspace/erp-db", () => ({ resolveDatabaseUrl: () => "", runtimeDatabaseProvider: () => "postgres" }));

import { autoBackupsToPrune, backupFileName } from "../db-backup";

describe("每日自動備份", () => {
  it("自動和手動備份的檔名分得開", () => {
    const at = new Date("2027-01-02T03:30:00.000Z");
    expect(backupFileName(true, at)).toBe("erp-auto-2027-01-02_03-30-00-000.dump");
    expect(backupFileName(false, at)).toBe("erp-2027-01-02_03-30-00-000.dump");
  });
  it("只清掉超過保留份數的舊自動備份，手動備份不動", () => {
    const names = ["erp-auto-2027-01-03_x.dump", "erp-2026-01-01_manual.dump", "erp-auto-2027-01-01_x.dump", "erp-auto-2027-01-02_x.dump"];
    expect(autoBackupsToPrune(names, 2)).toEqual(["erp-auto-2027-01-01_x.dump"]);
    expect(autoBackupsToPrune(names, 14)).toEqual([]);
  });
});
