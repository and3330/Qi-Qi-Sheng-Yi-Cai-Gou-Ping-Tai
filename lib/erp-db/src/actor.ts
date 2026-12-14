import { AsyncLocalStorage } from "node:async_hooks";

/**
 * 這次請求是誰在操作。API 伺服器在每個請求開頭設定，
 * 分錄、收付款單等單據寫入時由欄位預設值自動帶入「建立人」，
 * 不用每個寫入的地方都自己記，也就不會漏。
 * 排程、背景工作沒有人在操作，回傳 null。
 */
const actorStorage = new AsyncLocalStorage<{ name: string }>();

export function runAsActor<T>(name: string | null | undefined, fn: () => T): T {
  const clean = typeof name === "string" ? name.trim().slice(0, 100) : "";
  return clean ? actorStorage.run({ name: clean }, fn) : fn();
}

export function currentActorName(): string | null {
  return actorStorage.getStore()?.name ?? null;
}
