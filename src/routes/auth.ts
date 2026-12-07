import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { verifyPassword } from "../auth/password.js";
import {
  createSession,
  deleteSession,
  getSessionUser,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
} from "../auth/session.js";
import type { AppConfig } from "../config.js";
import type { UserRole } from "../db/seed.js";

const DUMMY_PASSWORD_HASH =
  "scrypt$00000000000000000000000000000000$" + "0".repeat(128);

const LOGIN_HTML = `<!doctype html>
<html lang="ro">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>P48 Live Chat — Autentificare</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #f8fafc; color: #0f172a; display: grid; place-items: center; min-height: 100vh; margin: 0; }
    .card { background: #fff; padding: 2rem; border-radius: 12px; box-shadow: 0 4px 20px rgba(15, 23, 42, 0.08); width: 100%; max-width: 360px; }
    h1 { font-size: 1.25rem; margin: 0 0 1rem; }
    label { display: block; font-size: 0.875rem; margin-bottom: 0.25rem; font-weight: 500; }
    input { width: 100%; box-sizing: border-box; padding: 0.625rem 0.75rem; margin-bottom: 1rem; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 0.95rem; }
    button { width: 100%; padding: 0.7rem; background: #0f172a; color: #fff; border: 0; border-radius: 8px; font-size: 0.95rem; font-weight: 600; cursor: pointer; }
    #msg { margin-top: 0.75rem; font-size: 0.875rem; min-height: 1.25rem; }
  </style>
</head>
<body>
  <main class="card">
    <h1>P48 · Autentificare</h1>
    <form id="login-form" method="post" action="/api/auth/login">
      <label for="email">Email</label>
      <input id="email" name="email" type="email" autocomplete="email" required />
      <label for="password">Parolă</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required />
      <button type="submit">Autentificare</button>
    </form>
    <p id="msg" role="status"></p>
  </main>
  <script>
    const form = document.getElementById("login-form");
    const msg = document.getElementById("msg");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      msg.textContent = "Se autentifică...";
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: form.email.value,
          password: form.password.value
        })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.user) {
        msg.textContent = "Autentificat ca " + data.user.email + " (" + data.user.role + ")";
        if (["admin", "supervizor", "agent"].includes(data.user.role)) {
          window.location.href = "/dashboard";
        }
      } else {
        msg.textContent = data.error || "Eroare la autentificare";
      }
    });
  </script>
</body>
</html>`;

interface LoginBody {
  email?: unknown;
  password?: unknown;
}

interface UserRow {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  password_hash: string;
  is_active: boolean;
}

export function registerAuthRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; pool: Pool }
): void {
  const { config, pool } = deps;

  app.get("/login", async (_request, reply) => {
    return reply.code(200).type("text/html; charset=utf-8").send(LOGIN_HTML);
  });

  app.post<{ Body: LoginBody }>(
    "/api/auth/login",
    {
      config: {
        rateLimit: {
          max: config.loginRateLimitMax,
          timeWindow: "1 minute",
        },
      },
    },
    async (request, reply) => {
      const body = request.body ?? {};
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const password = typeof body.password === "string" ? body.password : "";

      if (!email || !password || !email.includes("@")) {
        return reply.code(400).send({ error: "Invalid input" });
      }

      const { rows } = await pool.query<UserRow>(
        `SELECT id, email, name, role, password_hash, is_active
         FROM users
         WHERE email = $1
         LIMIT 1`,
        [email]
      );

      const user = rows[0];
      if (!user || !user.is_active) {
        await verifyPassword(password, DUMMY_PASSWORD_HASH);
        return reply.code(401).send({ error: "Invalid credentials" });
      }

      const valid = await verifyPassword(password, user.password_hash);
      if (!valid) {
        return reply.code(401).send({ error: "Invalid credentials" });
      }

      const rawToken = await createSession(pool, user.id, config.sessionSecret);

      reply.setCookie(SESSION_COOKIE_NAME, rawToken, {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: config.isProduction,
        maxAge: SESSION_TTL_SECONDS,
      });

      return reply.code(200).send({
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
        },
      });
    }
  );

  app.post("/api/auth/logout", async (request, reply) => {
    const rawToken = request.cookies[SESSION_COOKIE_NAME];
    if (rawToken) {
      await deleteSession(pool, rawToken, config.sessionSecret);
    }
    reply.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: config.isProduction,
    });
    return reply.code(200).send({ ok: true });
  });

  app.get("/api/me", async (request, reply) => {
    const rawToken = request.cookies[SESSION_COOKIE_NAME] ?? "";
    const user = await getSessionUser(pool, rawToken, config.sessionSecret);
    if (!user) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    return reply.code(200).send({ user });
  });
}
