/**
 * 共用試用公司是公開帳號，任何人都能登入。
 * 會讓下一個人進不來、會對外寄東西、或會動到金流與金鑰的操作，一律不開放。
 */
const BLOCKED_WRITES: RegExp[] = [
  /^\/admin\/users(\/|$)/, // 新增、修改、刪除帳號
  /^\/admin\/me\/change-password$/, // 改密碼
  /^\/api-keys(\/|$)/, // API 金鑰
  /^\/billing\/(subscribe|buy-credits|portal)$/,
  /^\/email(\/|$)/, // 對外寄信
  /^\/tenant-integrations(\/|$)/,
  /^\/integrations(\/|$)/,
  /^\/custom-roles(\/|$)/,
  /^\/menu-permissions(\/|$)/,
  /^\/backup(\/|$)/,
  /^\/data-sync(\/|$)/,
  /^\/import-export(\/|$)/,
];

export function isBlockedForDemo(method: string, path: string): boolean {
  if (["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase())) return false;
  return BLOCKED_WRITES.some((rule) => rule.test(path));
}

