/**
 * 把 ERP 現有檔案（附件、報帳收據、資料庫備份）從 Supabase 私有儲存複製到 Bunny。
 *
 * - 預設只盤點不複製；加 --apply 才真的複製。
 * - 只複製，不刪 Supabase 上的任何檔案（確認無誤後再另外處理）。
 * - Bunny 上已有同路徑且大小相同的檔案會跳過，所以可以重跑。
 * - 每個檔案複製後都會比對大小；有任何失敗，結束代碼為 1。
 *
 * 需要的環境變數：SUPABASE_STORAGE_KEY（原本就有）、BUNNY_STORAGE_ZONE、BUNNY_STORAGE_KEY、
 * 可選 BUNNY_STORAGE_HOST。不會印出任何金鑰。
 *
 * 用法：（在專案根目錄）pnpm exec tsx artifacts/api-server/scripts/migrate-storage-to-bunny.ts [--apply]
 */
import { SupabaseFileStorage } from "../src/lib/supabase-storage";
import { BunnyFileStorage } from "../src/lib/bunny-storage";

const apply = process.argv.includes("--apply");
const prefix = `${(process.env.PRIVATE_OBJECT_DIR || "private").replace(/\/+$/, "")}/`;

async function main() {
  const source = new SupabaseFileStorage();
  const target = new BunnyFileStorage();
  const from = source.bucket(source.config.bucket);
  const to = target.bucket(target.config.zone);

  const [files] = await from.getFiles({ prefix });
  const [existing] = await to.getFiles({ prefix });
  const already = new Map(existing.map(f => [f.name, Number(f.metadata.size ?? -1)]));
  const totalBytes = files.reduce((sum, f) => sum + Number(f.metadata.size ?? 0), 0);
  console.log(`Supabase 共 ${files.length} 個檔案，${(totalBytes / 1048576).toFixed(1)} MB；Bunny 已有 ${existing.length} 個`);

  let copied = 0, skipped = 0;
  const failed: string[] = [];
  for (const [i, file] of files.entries()) {
    const size = Number(file.metadata.size ?? -1);
    if (already.get(file.name) === size) { skipped++; continue; }
    if (!apply) { copied++; continue; }
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of file.createReadStream()) chunks.push(chunk as Buffer);
      const data = Buffer.concat(chunks);
      if (size >= 0 && data.length !== size) throw new Error("下載大小不符");
      await to.file(file.name).save(data);
      const [meta] = await to.file(file.name).getMetadata();
      if (Number(meta.size) !== data.length) throw new Error("上傳後大小不符");
      copied++;
    } catch (error) {
      failed.push(`${file.name}: ${error instanceof Error ? error.message : "失敗"}`);
    }
    if ((i + 1) % 50 === 0) console.log(`進度 ${i + 1}/${files.length}`);
  }

  console.log(apply
    ? `完成：複製 ${copied}、已存在跳過 ${skipped}、失敗 ${failed.length}`
    : `盤點：需要複製 ${copied}、已存在 ${skipped}（未複製，加 --apply 才會執行）`);
  for (const line of failed) console.log(`失敗 ${line}`);
  if (failed.length) process.exitCode = 1;
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : "搬移失敗");
  process.exitCode = 1;
});
