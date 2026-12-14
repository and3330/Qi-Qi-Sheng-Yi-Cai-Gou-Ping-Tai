import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { retainChatScope } from "@/lib/ai-chat-session";

const BASE = import.meta.env.BASE_URL.endsWith("/") ? import.meta.env.BASE_URL : import.meta.env.BASE_URL + "/";

export interface SessionUser {
  id: number;
  username: string;
  displayName: string;
  role: string;
  employeeId?: number | null;
  tenantId?: number;
  companyCode?: string | null;
  /** 套用的自訂角色：每個功能頁允許的動作（view／create／edit／delete）；沒有套用時是 null */
  customRole?: { id: string; name: string; permissions: Record<string, string[]> } | null;
  /** 平台管理員正用這個帳號的身分看畫面時，原本是誰 */
  impersonatedBy?: { id: number; username: string; displayName: string } | null;
}

interface AuthCtx {
  user: SessionUser | null;
  loading: boolean;
  needsSetup: boolean;
  shopAdmin: { username: string; name: string; email: string | null } | null;
  authError: string | null;
  connectShop: () => Promise<void>;
  login: (companyCode: string, username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  hasRole: (...roles: string[]) => boolean;
}

const Ctx = createContext<AuthCtx>({
  user: null, loading: true,
  needsSetup: false, shopAdmin: null, authError: null, connectShop: async () => {},
  login: async () => {}, logout: async () => {}, refresh: async () => {}, hasRole: () => false,
});

export function useAuth() { return useContext(Ctx); }

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [shopAdmin, setShopAdmin] = useState<AuthCtx["shopAdmin"]>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const userScopeRef = useRef<string | null>(null);

  const updateUser = (nextUser: SessionUser | null) => {
    const nextScope = nextUser
      ? `${nextUser.tenantId ?? ""}:${nextUser.id}:${nextUser.role}:${nextUser.companyCode ?? ""}`
      : null;
    if (userScopeRef.current !== nextScope) {
      queryClient.clear();
      userScopeRef.current = nextScope;
    }
    retainChatScope(nextScope);
    setUser(nextUser);
  };

  const connectShop = async () => {
    setAuthError(null);
    const res = await fetch("/erp-api/public/shop-login", {
      method: "POST", credentials: "include",
      headers: { "Content-Type": "application/json" }, body: "{}",
    });
    const data = await res.json();
    if (res.status === 401) { setNeedsSetup(false); setShopAdmin(null); setAuthError("請先登入商城管理者帳號，或使用下方 ERP 獨立帳號登入。"); return; }
    if (!res.ok) throw new Error(data.error || "無法接續商城登入，請稍後再試");
    sessionStorage.removeItem("erp-shop-auto-login-paused");
    setNeedsSetup(data.needsSetup === true);
    setShopAdmin(data.shopAdmin ?? null);
    if (data.user) {
      updateUser(data.user);
    }
  };

  const refresh = async () => {
    try {
      const res = await fetch(`/erp-api/admin/me`, { credentials: "include" });
      if (res.ok) {
        updateUser(await res.json());
      } else {
        updateUser(null);
        if (res.status === 401 && sessionStorage.getItem("erp-shop-auto-login-paused") !== "1") {
          await connectShop();
        } else if (res.status !== 401) {
          throw new Error("ERP 登入狀態暫時無法確認，請稍後再試");
        }
      }
    } catch (err) {
      updateUser(null);
      setAuthError(err instanceof Error ? err.message : "無法連線至 ERP，請稍後再試");
    }
    finally { setLoading(false); }
  };

  useEffect(() => { refresh(); }, []);

  // 登入回應只有基本身分，不含自訂角色；登入後另外補讀一次。
  // 讀不到就維持現狀，不會因此把人登出（後端仍會依角色把關）。
  const userId = user?.id;
  const needsCustomRole = !!user && user.customRole === undefined;
  useEffect(() => {
    if (!needsCustomRole) return;
    let cancelled = false;
    fetch(`/erp-api/admin/me`, { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then((me) => {
        if (cancelled || !me || me.id !== userId) return;
        setUser((current) => (current && current.id === me.id ? { ...current, customRole: me.customRole ?? null } : current));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [userId, needsCustomRole]);

  const login = async (companyCode: string, username: string, password: string) => {
    const res = await fetch(`/erp-api/admin/login`, {
      method: "POST", credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ companyCode, username, password }),
    });
    if (!res.ok) {
      const e = await res.json().catch(() => ({ error: "登入失敗" }));
      throw new Error(e.error || "登入失敗");
    }
    updateUser(await res.json());
  };

  const logout = async () => {
    sessionStorage.setItem("erp-shop-auto-login-paused", "1");
    try {
      await fetch(`/erp-api/admin/logout`, { method: "POST", credentials: "include" });
    } finally {
      // Never leave tenant data in memory if logout fails or the network drops.
      updateUser(null);
      window.location.href = `${BASE}login`;
    }
  };

  const hasRole = (...roles: string[]) =>
    !!user && (roles.length === 0 || user.role === "super_admin" || roles.includes(user.role));

  return <Ctx.Provider value={{ user, loading, needsSetup, shopAdmin, authError, connectShop, login, logout, refresh, hasRole }}>{children}</Ctx.Provider>;
}
