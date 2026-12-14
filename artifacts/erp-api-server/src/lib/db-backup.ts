import { spawn } from "child_process";
import { pipeline } from "stream/promises";
import { objectStorageClient as storage, objectStorageBucketId as bucketId, privateObjectDir as privateDir } from "./object-storage";
import { resolveDatabaseUrl, runtimeDatabaseProvider } from "@workspace/erp-db";

export const BACKUP_PREFIX = `${privateDir.replace(/\/+$/, "")}/db-backups`;
/** 每日自動備份的檔名開頭；手動備份是 erp-，兩種分開，自動清理只動自動備份 */
export const AUTO_BACKUP_HEAD = "erp-auto-";
/** 自動備份保留幾份（每天一份，約兩週） */
export const AUTO_BACKUP_KEEP = 14;

export interface BackupResult { name: string; path: string; size: number; sizeMb: number; createdAt: string }

/** 備份檔名：手動 erp-時間.dump、自動 erp-auto-時間.dump */
export function backupFileName(auto: boolean, now: Date = new Date()): string {
  const ts = now.toISOString().replace(/[:.]/g, "-").replace("T", "_").replace("Z", "");
  return `${auto ? AUTO_BACKUP_HEAD : "erp-"}${ts}.dump`;
}

/** 從自動備份的檔名清單挑出要刪的舊檔：檔名帶時間，照檔名排序就是照時間排序 */
export function autoBackupsToPrune(names: string[], keep: number = AUTO_BACKUP_KEEP): string[] {
  const auto = names.filter(n => n.startsWith(AUTO_BACKUP_HEAD) && n.endsWith(".dump")).sort();
  return auto.slice(0, Math.max(0, auto.length - Math.max(1, keep)));
}

/** 把整個資料庫倒出來存到物件儲存。失敗會把寫到一半的檔案刪掉再丟錯。 */
export async function runDatabaseBackup(opts: { triggeredBy: string; auto?: boolean }): Promise<BackupResult> {
  if (!bucketId) throw new Error("Object Storage 未設定");
  const dbUrl = resolveDatabaseUrl();
  const filename = backupFileName(opts.auto === true);
  const objectPath = `${BACKUP_PREFIX}/${filename}`;
  const file = storage.bucket(bucketId).file(objectPath);

  let stderr = "";
  let dump: ReturnType<typeof spawn> | null = null;
  try {
    const writeStream = file.createWriteStream({
      contentType: "application/octet-stream",
      resumable: false,
      metadata: { metadata: { source: "erp-backup", triggeredBy: opts.triggeredBy } },
    });

    // 使用 custom pg_dump format (-Fc) — 比純 SQL 小且支援平行還原
    dump = spawn("pg_dump", ["-Fc", "--no-owner", "--no-acl",
      ...(runtimeDatabaseProvider() === "supabase" ? ["--schema=public"] : []),
      dbUrl], { stdio: ["ignore", "pipe", "pipe"] });
    dump.stderr!.on("data", (chunk) => { stderr += chunk.toString(); if (stderr.length > 4096) stderr = stderr.slice(-4096); });

    // 子行程錯誤 promise（spawn 失敗 / pg_dump 非 0 退出）
    const childExit = new Promise<void>((resolve, reject) => {
      dump!.on("error", (err) => reject(new Error("pg_dump spawn 失敗：" + err.message)));
      dump!.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`pg_dump 非 0 退出 (code=${code})：${stderr.slice(0, 500)}`));
      });
    });

    // pipeline 同時等 stdout 跟 writeStream 都正常結束；任一端錯誤會 reject 並自動 destroy 另一端
    await Promise.all([childExit, pipeline(dump.stdout!, writeStream)]);

    // 上傳完成才 stat（getMetadata 確認真的寫進去了）
    const [meta] = await file.getMetadata();
    const size = Number(meta.size || 0);
    if (size <= 0) throw new Error("備份檔是空的");
    return { name: filename, path: objectPath, size, sizeMb: Math.round((size / 1024 / 1024) * 100) / 100, createdAt: new Date().toISOString() };
  } catch (err) {
    if (dump && !dump.killed) { try { dump.kill("SIGKILL"); } catch {} }
    try { await file.delete({ ignoreNotFound: true } as any); } catch {}
    throw err;
  }
}

/** 每日自動備份：備份成功後才清掉超過保留份數的舊自動備份（手動備份不動） */
export async function runScheduledBackup(): Promise<BackupResult & { pruned: number }> {
  const result = await runDatabaseBackup({ triggeredBy: "scheduler", auto: true });
  const bucket = storage.bucket(bucketId!);
  const [files] = await bucket.getFiles({ prefix: `${BACKUP_PREFIX}/${AUTO_BACKUP_HEAD}` });
  const old = autoBackupsToPrune(files.map(f => f.name.split("/").pop() || ""));
  let pruned = 0;
  for (const name of old) {
    try { await bucket.file(`${BACKUP_PREFIX}/${name}`).delete({ ignoreNotFound: true } as any); pruned++; } catch {}
  }
  return { ...result, pruned };
}
