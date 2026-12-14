/**
 * 從銀行明細的「對方戶名／帳號」認出是哪一位老師（老闆 2026-12-06）。
 * 派遣機構會收到老師轉進來的代課費，先暫收，之後再轉給別的老師；要知道錢是誰的才對得了帳。
 * 這裡只做比對（不碰資料庫），方便測試。
 *
 * - 先比帳號：明細裡的數字和老師的銀行帳號相符（不看前面的 0、空白與橫線）。
 * - 帳號比不到才比戶名：明細文字剛好就是老師姓名或戶名；三個字以上的姓名出現在備註裡也算。
 *   兩個字的姓名一定要整段相同才算，避免「王明」認到「王明企業社」。
 * - 比到兩位以上（同名、共用帳戶）就不自動認，列出來給人選。
 */
export interface PayeeTeacher { id: number; name: string; bankAccountName?: string | null; bankAccountNumber?: string | null }
export interface TeacherHit {
  /** 認出來的老師；null 表示有兩位以上可能，請看 candidates */
  teacher: { id: number; name: string } | null;
  by: "account" | "name";
  candidates: Array<{ id: number; name: string }>;
}

const MIN_ACCOUNT_DIGITS = 8;
const accountKey = (value: unknown) => String(value ?? "").replace(/\D/g, "").replace(/^0+/, "");
const nameKey = (value: unknown) => String(value ?? "").replace(/[\s\d\-_.,，。:：;；()（）*＊/／]/g, "").toLowerCase();

export function buildTeacherMatcher(teachers: PayeeTeacher[]): (counterparty: string | null | undefined) => TeacherHit | null {
  const accounts = teachers
    .map((t) => ({ t, key: accountKey(t.bankAccountNumber) }))
    .filter((a) => a.key.length >= MIN_ACCOUNT_DIGITS);
  const names = teachers.flatMap((t) => [...new Set([nameKey(t.name), nameKey(t.bankAccountName)])].filter((key) => key.length >= 2).map((key) => ({ t, key })));

  const result = (found: PayeeTeacher[], by: TeacherHit["by"]): TeacherHit | null => {
    const unique = [...new Map(found.map((t) => [t.id, { id: t.id, name: t.name }])).values()];
    if (unique.length === 0) return null;
    return { teacher: unique.length === 1 ? unique[0] : null, by, candidates: unique };
  };

  return (counterparty) => {
    const text = String(counterparty ?? "");
    if (!text.trim()) return null;
    const runs = (text.match(/\d[\d\- ]{6,}\d/g) ?? []).map(accountKey).filter((run) => run.length >= MIN_ACCOUNT_DIGITS);
    if (runs.length > 0) {
      const hit = result(accounts.filter((a) => runs.some((run) => run === a.key || run.endsWith(a.key) || a.key.endsWith(run))).map((a) => a.t), "account");
      if (hit) return hit;
    }
    const whole = nameKey(text);
    if (!whole) return null;
    const exact = result(names.filter((n) => n.key === whole).map((n) => n.t), "name");
    if (exact) return exact;
    return result(names.filter((n) => n.key.length >= 3 && whole.includes(n.key)).map((n) => n.t), "name");
  };
}

/**
 * 從銀行明細的對方戶名認出是哪一個客戶或廠商（老闆 2026-12-07：銀行明細直接開收付款單，先猜好對象）。
 * 只比名稱：全名、簡稱，或去掉「股份有限公司／有限公司」後的名字，整段相同或出現在明細文字裡（三個字以上）。
 * 比到兩個以上、而且沒有哪一個名字特別長，就不猜。
 */
export interface PayeeParty { id: number; name: string; shortName?: string | null }
const COMPANY_SUFFIX = /(股份有限公司|有限公司|企業社|工作室|商行)$/;

export function buildPartyMatcher(parties: PayeeParty[]): (...texts: Array<string | null | undefined>) => { id: number; name: string } | null {
  const keys = parties.flatMap((p) => {
    const full = nameKey(p.name);
    return [...new Set([full, nameKey(p.shortName), full.replace(COMPANY_SUFFIX, "")])].filter((key) => key.length >= 2).map((key) => ({ p, key }));
  });
  return (...texts) => {
    for (const text of texts) {
      const whole = nameKey(text);
      if (!whole) continue;
      const hits = keys.filter((k) => k.key === whole || (k.key.length >= 3 && whole.includes(k.key)));
      if (hits.length === 0) continue;
      const longest = Math.max(...hits.map((h) => h.key.length));
      const best = [...new Map(hits.filter((h) => h.key.length === longest).map((h) => [h.p.id, h.p])).values()];
      if (best.length === 1) return { id: best[0].id, name: best[0].name };
      return null;
    }
    return null;
  };
}
