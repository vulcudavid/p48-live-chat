import { createHmac, randomBytes } from "node:crypto";
import type { Pool } from "pg";
import type { UserRole } from "../db/seed.js";

export const SESSION_COOKIE_NAME = "p48_session";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export function hashSessionToken(rawToken: string, secret: string): string {
  return createHmac("sha256", secret).update(rawToken).digest("hex");
}

export async function createSession(pool: Pool, userId: string, secret: string): Promise<string> {
  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = hashSessionToken(rawToken, secret);

  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at)
     VALUES ($1, $2, NOW() + make_interval(secs => $3))`,
    [userId, tokenHash, SESSION_TTL_SECONDS]
  );

  return rawToken;
}

export async function getSessionUser(
  pool: Pool,
  rawToken: string,
  secret: string
): Promise<AuthUser | null> {
  if (!rawToken) {
    return null;
  }
  const tokenHash = hashSessionToken(rawToken, secret);

  const { rows } = await pool.query<AuthUser>(
    `SELECT u.id, u.email, u.name, u.role
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1
       AND s.expires_at > NOW()
       AND u.is_active = TRUE
     LIMIT 1`,
    [tokenHash]
  );

  return rows[0] ?? null;
}

export async function deleteSession(pool: Pool, rawToken: string, secret: string): Promise<void> {
  if (!rawToken) {
    return;
  }
  const tokenHash = hashSessionToken(rawToken, secret);
  await pool.query("DELETE FROM sessions WHERE token_hash = $1", [tokenHash]);
}
