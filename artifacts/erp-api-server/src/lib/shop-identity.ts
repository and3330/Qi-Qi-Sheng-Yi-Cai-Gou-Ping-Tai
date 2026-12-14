import type { Request } from "express";
import cookieParser from "cookie-parser";
import { pool } from "@workspace/erp-db";

export interface ShopIdentity { id: number; username: string; name: string; email: string | null }

/** Verify the signed shop cookie AND its live server-side session, never a browser-provided member id. */
export async function shopIdentity(req: Request): Promise<ShopIdentity | null> {
  const raw = req.cookies?.["connect.sid"];
  const secret = process.env.SESSION_SECRET;
  if (typeof raw !== "string" || !raw.startsWith("s:") || !secret) return null;
  const sid = cookieParser.signedCookie(raw, secret);
  if (typeof sid !== "string" || sid === raw) return null;
  const { rows } = await pool.query(
    `SELECT m.id, m.username, m.name, m.email
       FROM public.session s JOIN public.members m ON m.id::text = s.sess->>'memberId'
      WHERE s.sid = $1 AND s.expire > now() AND m.is_active = true AND m.role = 'admin'`,
    [sid],
  );
  return rows[0] ?? null;
}
