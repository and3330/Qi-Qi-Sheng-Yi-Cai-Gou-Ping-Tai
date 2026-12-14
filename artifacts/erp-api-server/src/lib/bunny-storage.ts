import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { finished } from "node:stream/promises";
import type { FileStorage, StoredFile } from "./storage-contract";

/**
 * Bunny Edge Storage：ERP 的附件、報帳收據、資料庫備份都放這裡。
 * 只透過 Storage API（AccessKey＝儲存區密碼）在伺服器端讀寫，
 * 不產生公開網址；使用者一律經 ERP 的權限檢查後由 API 轉送檔案。
 */
export function bunnyStorageConfig(env = process.env) {
  const zone = env.BUNNY_STORAGE_ZONE || "";
  const key = env.BUNNY_STORAGE_KEY || "";
  const host = env.BUNNY_STORAGE_HOST || "sg.storage.bunnycdn.com";
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/i.test(zone) || key.length < 20 || /\s/.test(key) ||
      !/^([a-z]{2,3}\.)?storage\.bunnycdn\.com$/.test(host)) {
    throw new Error("Bunny storage configuration required");
  }
  return { zone, key, host };
}

function objectKey(path: string): string {
  const key = path.replace(/^\/+/, "");
  if (!key || key.split("/").some(p => p === "." || p === "..") || /[\0\r\n]/.test(key)) {
    throw new Error("Invalid storage object path");
  }
  return key;
}

/** 不帶上游回應內容或網址：網址含檔名，回應可能含敏感資訊。 */
function storageFailure(status?: number) {
  return new Error(`Bunny storage request failed${status ? ` (HTTP ${status})` : ""}`);
}

interface BunnyObject {
  ObjectName: string;
  Path: string;
  Length: number;
  DateCreated?: string;
  LastChanged?: string;
  IsDirectory: boolean;
}

export class BunnyFileStorage implements FileStorage {
  readonly config: ReturnType<typeof bunnyStorageConfig>;

  constructor(env = process.env, private readonly fetcher: typeof fetch = fetch) {
    this.config = bunnyStorageConfig(env);
  }

  private url(path: string, folder = false): string {
    const encoded = path ? objectKey(path).split("/").filter(Boolean).map(encodeURIComponent).join("/") : "";
    return `https://${this.config.host}/${encodeURIComponent(this.config.zone)}/${encoded}${folder && encoded ? "/" : ""}`;
  }

  private async request(method: string, url: string, init: { body?: NonNullable<Parameters<typeof fetch>[1]>["body"]; length?: number; okMissing?: boolean } = {}) {
    const headers = new Headers({ AccessKey: this.config.key });
    if (init.body !== undefined) {
      headers.set("Content-Type", "application/octet-stream");
      if (init.length !== undefined) headers.set("Content-Length", String(init.length));
    }
    let response: Response;
    try {
      response = await this.fetcher(url, {
        method, headers, signal: AbortSignal.timeout(300_000),
        ...(init.body !== undefined ? { body: init.body, duplex: "half" as const } : {}),
      } as NonNullable<Parameters<typeof fetch>[1]>);
    } catch { throw storageFailure(); }
    if (init.okMissing && response.status === 404) { await response.body?.cancel(); return null; }
    if (!response.ok) { await response.body?.cancel(); throw storageFailure(response.status); }
    return response;
  }

  private async list(folder: string): Promise<BunnyObject[]> {
    const response = await this.request("GET", this.url(folder, true), { okMissing: true });
    if (!response) return [];
    const data = await response.json().catch(() => { throw storageFailure(); });
    if (!Array.isArray(data)) throw storageFailure();
    return data as BunnyObject[];
  }

  private async find(name: string): Promise<BunnyObject | undefined> {
    const slash = name.lastIndexOf("/");
    const folder = slash > 0 ? name.slice(0, slash) : "";
    const base = name.slice(slash + 1);
    return (await this.list(folder)).find(o => !o.IsDirectory && o.ObjectName === base);
  }

  bucket(id: string) {
    if (id !== this.config.zone) throw new Error("Unexpected storage bucket");
    return {
      file: (path: string): StoredFile => this.file(path),
      getFiles: async ({ prefix }: { prefix: string }): Promise<[StoredFile[]]> => {
        const wanted = objectKey(prefix);
        const root = wanted.endsWith("/") ? wanted.slice(0, -1) : wanted.split("/").slice(0, -1).join("/");
        const files: StoredFile[] = [];
        const walk = async (folder: string, depth: number): Promise<void> => {
          if (depth > 20 || files.length > 100_000) throw new Error("Storage listing limit exceeded");
          for (const item of await this.list(folder)) {
            const path = `${folder ? folder + "/" : ""}${item.ObjectName}`;
            if (item.IsDirectory) { await walk(path, depth + 1); continue; }
            if (!path.startsWith(wanted)) continue;
            const file = this.file(path);
            file.metadata = { size: item.Length, timeCreated: toIso(item.DateCreated) };
            files.push(file);
          }
        };
        await walk(root, 0);
        return [files];
      },
    };
  }

  private file(path: string): StoredFile {
    const name = objectKey(path);
    const upload = async (body: Buffer | Readable, length: number) => {
      const payload = Buffer.isBuffer(body)
        ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
        : Readable.toWeb(body) as NonNullable<Parameters<typeof fetch>[1]>["body"];
      const response = await this.request("PUT", this.url(name), { body: payload, length });
      await response?.body?.cancel();
    };
    return {
      name, metadata: {},
      getMetadata: async () => {
        const found = await this.find(name);
        if (!found) throw storageFailure(404);
        return [{ size: found.Length, timeCreated: toIso(found.DateCreated) }];
      },
      save: async (data) => { await upload(data, data.byteLength); },
      exists: async () => [Boolean(await this.find(name))],
      delete: async (options) => {
        const response = await this.request("DELETE", this.url(name), { okMissing: true });
        if (!response) {
          if (options?.ignoreNotFound) return;
          throw storageFailure(404);
        }
        await response.body?.cancel();
      },
      createReadStream: () => {
        const request = this.request.bind(this);
        const url = this.url(name);
        return Readable.from((async function* () {
          const response = await request("GET", url);
          if (!response?.body) throw storageFailure();
          const reader = response.body.getReader();
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              yield Buffer.from(value);
            }
          } finally { await reader.cancel().catch(() => undefined); }
        })());
      },
      createWriteStream: (options) => {
        // Bunny 上傳要先知道大小：先寫到暫存檔，收完再整份上傳；上傳成功才算 finish。
        let dir: string | undefined;
        let spool: ReturnType<typeof createWriteStream> | undefined;
        const ready = mkdtemp(join(tmpdir(), "erp-bunny-")).then(d => {
          dir = d;
          spool = createWriteStream(join(d, "upload"));
          return spool;
        });
        const cleanup = () => dir ? rm(dir, { recursive: true, force: true }).catch(() => undefined) : undefined;
        return new Writable({
          write(chunk, _encoding, callback) {
            ready.then(s => { s.write(chunk, callback); }, callback);
          },
          final: (callback) => {
            void (async () => {
              const s = await ready;
              s.end();
              await finished(s);
              if (options?.overwrite === false && await this.find(name)) throw new Error("Storage object already exists");
              const file = join(dir!, "upload");
              await upload(createReadStream(file), (await stat(file)).size);
            })().then(() => cleanup()).then(() => callback(), async error => { await cleanup(); callback(error); });
          },
          destroy(error, callback) {
            spool?.destroy();
            void Promise.resolve(cleanup()).then(() => callback(error));
          },
        });
      },
    };
  }
}

function toIso(value?: string): string | undefined {
  if (!value) return undefined;
  // Bunny 回傳的時間沒有時區（UTC），補上 Z 才不會被當成本地時間
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`;
  const time = Date.parse(iso);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}
