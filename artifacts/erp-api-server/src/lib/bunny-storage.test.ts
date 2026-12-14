import { describe, it, expect, vi } from "vitest";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { BunnyFileStorage, bunnyStorageConfig } from "./bunny-storage";

const env = { BUNNY_STORAGE_ZONE: "erp-private", BUNNY_STORAGE_KEY: "unit-test-only-not-a-real-password" };
const zone = "erp-private";
type Init = NonNullable<Parameters<typeof fetch>[1]>;
function fakeFetch(run: (url: string, init: Init) => Promise<Response>) {
  return vi.fn(async (url, init = {}) => run(String(url), init)) as unknown as typeof fetch;
}
async function bodyBytes(body: Init["body"]): Promise<Buffer> {
  if (body instanceof Uint8Array) return Buffer.from(body);
  const chunks: Buffer[] = [];
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

describe("Bunny private storage", () => {
  it("requires a zone, a password and a Bunny storage host, and rejects unsafe paths", () => {
    expect(() => bunnyStorageConfig({})).toThrow();
    expect(() => bunnyStorageConfig({ ...env, BUNNY_STORAGE_HOST: "evil.example.com" })).toThrow();
    expect(bunnyStorageConfig(env).host).toBe("sg.storage.bunnycdn.com");
    expect(bunnyStorageConfig({ ...env, BUNNY_STORAGE_HOST: "storage.bunnycdn.com" }).host).toBe("storage.bunnycdn.com");
    const storage = new BunnyFileStorage(env);
    expect(() => storage.bucket("other")).toThrow();
    for (const path of ["", "../private", "private/../other", "private/\0key"]) {
      expect(() => storage.bucket(zone).file(path)).toThrow();
    }
  });

  it("uploads with the zone password and the exact byte length", async () => {
    const request = fakeFetch(async (url, init) => {
      expect(url).toBe("https://sg.storage.bunnycdn.com/erp-private/private/attachments/a%20b.png");
      expect(init.method).toBe("PUT");
      const headers = new Headers(init.headers);
      expect(headers.get("AccessKey")).toBe(env.BUNNY_STORAGE_KEY);
      expect(headers.get("Content-Length")).toBe("5");
      expect((await bodyBytes(init.body)).toString()).toBe("hello");
      return new Response(null, { status: 201 });
    });
    await new BunnyFileStorage(env, request).bucket(zone).file("/private/attachments/a b.png").save(Buffer.from("hello"));
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("streams downloads and hides upstream details in errors", async () => {
    const ok = fakeFetch(async () => new Response("verified backup"));
    const chunks = [];
    for await (const chunk of new BunnyFileStorage(env, ok).bucket(zone).file("private/x.dump").createReadStream()) chunks.push(chunk);
    expect(Buffer.concat(chunks).toString()).toBe("verified backup");

    const bad = fakeFetch(async () => new Response("secret upstream text", { status: 401 }));
    const stream = new BunnyFileStorage(env, bad).bucket(zone).file("private/x.dump").createReadStream();
    await expect((async () => { for await (const _ of stream) { /* drain */ } })()).rejects.toThrow("Bunny storage request failed (HTTP 401)");
  });

  it("checks existence and metadata from the folder listing", async () => {
    const request = fakeFetch(async (url) => {
      expect(url).toBe("https://sg.storage.bunnycdn.com/erp-private/private/db-backups/");
      return Response.json([
        { ObjectName: "erp-1.dump", Path: "/erp-private/private/db-backups/", Length: 42, DateCreated: "2026-11-22T08:00:00.123", IsDirectory: false },
      ]);
    });
    const bucket = new BunnyFileStorage(env, request).bucket(zone);
    expect(await bucket.file("private/db-backups/erp-1.dump").exists()).toEqual([true]);
    expect(await bucket.file("private/db-backups/missing.dump").exists()).toEqual([false]);
    const [meta] = await bucket.file("private/db-backups/erp-1.dump").getMetadata();
    expect(meta).toEqual({ size: 42, timeCreated: "2026-11-22T08:00:00.123Z" });
  });

  it("treats a missing folder as empty and walks sub-folders when listing", async () => {
    const request = fakeFetch(async (url) => {
      if (url.endsWith("/private/")) return Response.json([
        { ObjectName: "db-backups", Length: 0, IsDirectory: true },
        { ObjectName: "other.txt", Length: 1, IsDirectory: false },
      ]);
      if (url.endsWith("/private/db-backups/")) return Response.json([
        { ObjectName: "erp-2.dump", Length: 7, DateCreated: "2026-11-22T09:00:00", IsDirectory: false },
      ]);
      return new Response("[]", { status: 404 });
    });
    const bucket = new BunnyFileStorage(env, request).bucket(zone);
    const [files] = await bucket.getFiles({ prefix: "private/db-backups/" });
    expect(files.map(f => [f.name, f.metadata.size])).toEqual([["private/db-backups/erp-2.dump", 7]]);
    const [all] = await bucket.getFiles({ prefix: "private/" });
    expect(all.map(f => f.name).sort()).toEqual(["private/db-backups/erp-2.dump", "private/other.txt"]);
    const [none] = await bucket.getFiles({ prefix: "private/nothing/" });
    expect(none).toEqual([]);
  });

  it("deletes, honouring ignoreNotFound", async () => {
    const request = fakeFetch(async (url, init) => {
      expect(init.method).toBe("DELETE");
      return url.endsWith("gone.png") ? new Response("[]", { status: 404 }) : new Response(null, { status: 200 });
    });
    const bucket = new BunnyFileStorage(env, request).bucket(zone);
    await bucket.file("private/a.png").delete();
    await bucket.file("private/gone.png").delete({ ignoreNotFound: true });
    await expect(bucket.file("private/gone.png").delete()).rejects.toThrow();
  });

  it("finishes a streamed upload only after Bunny accepts the whole file", async () => {
    let complete!: () => void;
    const remote = new Promise<void>(resolve => { complete = resolve; });
    let received = 0;
    const request = fakeFetch(async (_url, init) => {
      expect(new Headers(init.headers).get("Content-Length")).toBe(String(128 * 1024));
      received = (await bodyBytes(init.body)).length;
      await remote;
      return new Response(null, { status: 201 });
    });
    const out = new BunnyFileStorage(env, request).bucket(zone).file("private/db-backups/erp-3.dump").createWriteStream();
    let finished = false;
    const done = pipeline(Readable.from([Buffer.alloc(64 * 1024, 1), Buffer.alloc(64 * 1024, 2)]), out).then(() => { finished = true; });
    await new Promise(r => setTimeout(r, 50));
    expect(finished).toBe(false);
    complete();
    await done;
    expect(received).toBe(128 * 1024);
  });

  it("fails a streamed upload when Bunny rejects it", async () => {
    const request = fakeFetch(async (_url, init) => { await bodyBytes(init.body); return new Response("no", { status: 400 }); });
    const out = new BunnyFileStorage(env, request).bucket(zone).file("private/db-backups/erp-4.dump").createWriteStream();
    await expect(pipeline(Readable.from([Buffer.from("data")]), out)).rejects.toThrow("Bunny storage request failed (HTTP 400)");
  });
});
