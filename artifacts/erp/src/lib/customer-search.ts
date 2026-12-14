import { useQuery } from "@tanstack/react-query";

/**
 * 列表用關鍵字找客戶：打全名或簡稱都找得到（老闆 2026-12-04）。
 * 列表上顯示的是客戶全名，簡稱另外從這裡對回來，所以各列表不用自己多帶欄位。
 */
let aliases = new Map<string, string>();

/** 在列表頁最上面呼叫一次，把「全名 → 簡稱、編號」載進來 */
export function useCustomerAliases(): void {
  const { data } = useQuery<Array<{ name: string; shortName: string | null; customerCode: string | null }>>({
    queryKey: ["/erp-api/customers/aliases"],
    queryFn: async () => {
      const response = await fetch("/erp-api/customers/aliases", { credentials: "include" });
      if (!response.ok) throw new Error("無法取得客戶簡稱");
      return response.json();
    },
    staleTime: 5 * 60_000,
  });
  if (data) aliases = new Map(data.map(c => [c.name, `${c.shortName ?? ""} ${c.customerCode ?? ""}`.toLowerCase()]));
}

/** 這個客戶名稱（全名）對不對得上關鍵字：全名、簡稱、客戶編號其中一個包含就算 */
export function customerHit(name: string | null | undefined, keyword: string): boolean {
  const q = keyword.trim().toLowerCase();
  if (!q) return true;
  const full = String(name ?? "");
  return full.toLowerCase().includes(q) || (aliases.get(full) ?? "").includes(q);
}
