import { AI_FORBIDDEN_TABLES } from "./ai-schema";

// SQL 安全驗證：必須是純粹的 SELECT 語句
export function validateSelectOnly(sql: string): { ok: true } | { ok: false; reason: string } {
  let s = sql.trim();
  if (s.endsWith(";")) s = s.slice(0, -1).trim();
  if (s.includes(";")) return { ok: false, reason: "不允許多個 SQL 敘述" };
  if (!/^(select|with)\s/i.test(s)) return { ok: false, reason: "只允許 SELECT / WITH 查詢" };

  const forbidden = [
    "insert", "update", "delete", "drop", "truncate", "alter", "create",
    "grant", "revoke", "copy", "call", "execute", "merge", "vacuum",
    "reindex", "comment", "lock", "do", "analyze", "checkpoint", "begin",
    "commit", "rollback", "savepoint", "set", "reset", "discard", "show",
    "listen", "notify", "unlisten", "load", "cluster", "refresh",
  ];
  const lc = s.toLowerCase();
  for (const kw of forbidden) {
    const re = new RegExp(`\\b${kw}\\b`, "i");
    if (re.test(lc)) return { ok: false, reason: `不允許關鍵字：${kw.toUpperCase()}` };
  }
  for (const t of AI_FORBIDDEN_TABLES) {
    const re = new RegExp(`\\b${t}\\b`, "i");
    if (re.test(lc)) return { ok: false, reason: `不允許查詢資料表：${t}` };
  }
  // 系統表與系統函式一律不准碰：pg_ 開頭的全部擋掉（pg_sleep、pg_read_file、pg_terminate_backend…）
  if (/\b(pg_\w*|information_schema)\b/i.test(s)) {
    return { ok: false, reason: "不允許查詢系統表或系統函式" };
  }
  // 公司隔離靠連線上的 app.tenant_id 設定；set_config 是函式不是 SET 敘述，
  // 上面的關鍵字清單擋不到，要另外擋，否則可以在查詢裡切換成別家公司
  if (/\b(set_config|current_setting|dblink\w*|lo_\w+|query_to_xml\w*|database_to_xml\w*|table_to_xml\w*|xmlparse)\b/i.test(s)) {
    return { ok: false, reason: "不允許使用會改變連線設定或讀取外部資料的函式" };
  }
  return { ok: true };
}

export function enforceLimit(sql: string, max = 200): string {
  let s = sql.trim();
  if (s.endsWith(";")) s = s.slice(0, -1).trim();
  if (/\blimit\s+\d+\s*$/i.test(s)) {
    return s.replace(/\blimit\s+(\d+)\s*$/i, (_m, n) => `LIMIT ${Math.min(Number(n), max)}`);
  }
  return `${s} LIMIT ${max}`;
}
