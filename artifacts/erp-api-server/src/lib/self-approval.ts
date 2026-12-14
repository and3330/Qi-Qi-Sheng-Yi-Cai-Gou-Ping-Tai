import { FULL_ACCESS_ROLES } from "./role-defaults";

/** 是不是自己送的申請（老闆、管理員、平台管理員不受限，機器金鑰沒有「自己」） */
export function selfApprovalBlocked(role: string | undefined, username: string | undefined, requestedBy: string | null | undefined): boolean {
  if (!username || !requestedBy) return false;
  if (role && FULL_ACCESS_ROLES.includes(role)) return false;
  return username.trim().toLowerCase() === requestedBy.trim().toLowerCase();
}
