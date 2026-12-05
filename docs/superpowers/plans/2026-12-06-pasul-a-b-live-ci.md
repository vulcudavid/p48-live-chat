# Pasul A (Live din ziua 1 pe Railway) & Pasul B (CI din ziua 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and verify the production-ready Railway deployment skeleton (Fastify HTTP server + PostgreSQL 16 migrations/seeding + cookie-based auth + background worker + multi-stage Dockerfile + smoke test) and day-1 GitHub Actions CI pipeline for P48 without writing feature code beyond Pasul A & B.

**Architecture:** A single TypeScript (ESM, Node 22 LTS) codebase builds into `dist/` via a multi-stage `node:22-alpine` Dockerfile. The `web` service runs SQL migrations, idempotent role seeding, and a Fastify v5 server (`trustProxy: true`, `0.0.0.0:$PORT`) backed by `pg` and `ws`-ready dependencies; the `worker` service shares the same image and executes `npm run worker` for periodic background maintenance (pruning expired sessions). GitHub Actions validates lint, typecheck, integration tests against a real `postgres:16` service, `npm audit --omit=dev`, and `ledger-lint.py`.

**Tech Stack:** Node.js 22 LTS, TypeScript 5 (`strict: true`, `NodeNext`), Fastify v5, `@fastify/cookie`, `@fastify/formbody`, `@fastify/rate-limit`, `pg`, `ws`, Vitest, ESLint, Docker, GitHub Actions, PostgreSQL 16.

**Spec:** [`docs/brief.md`](../../brief.md), [`docs/agents/DECISIONS.md`](../../agents/DECISIONS.md) (`D-001`), [`docs/agents/CONTRACTS.md`](../../agents/CONTRACTS.md).

## Global Constraints

- Fastify MUST be configured with `trustProxy: true` and listen on `0.0.0.0` and `Number(process.env.PORT || 3000)`.
- `GET /health` MUST execute a real `SELECT 1` query against PostgreSQL and return `200` when connected or `503` if the database fails.
- `GET /login` serves an HTML login form; `POST /api/auth/login` is rate-limited; `GET /api/me` is protected (`401` without valid session).
- Session cookie `p48_session` MUST be `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` when `NODE_ENV=production`.
- Startup MUST fail fast (throw and exit non-zero) if `SESSION_SECRET` is missing (and `< 32` characters in `NODE_ENV=production`), with zero hardcoded fallback secret.
- SQL migrations MUST run automatically and idempotently; seed MUST upsert the 4 roles (`admin`, `supervizor`, `agent`, `vizitator`) using passwords exclusively from `SEED_ADMIN_PASSWORD`, `SEED_SUPERVISOR_PASSWORD`, `SEED_AGENT_PASSWORD`, `SEED_VISITOR_PASSWORD`.
- Multi-stage `Dockerfile` MUST run as non-root `USER node` and its `CMD` MUST run migrations, seed, and `exec node dist/server.js`; `npm run worker` runs the background worker skeleton.
- CI (`.github/workflows/ci.yml`) MUST run linter, tests against a real `postgres:16` container, `npm audit --omit=dev`, and `python3 docs/agents/tools/ledger-lint.py`.
- Follow TDD on every task (`test -> fail -> implement -> pass -> commit`). Never run `git push` or `gh repo create` without explicit user permission.

## Review Focus

1. `NODE_ENV=production` with missing, whitespace-only, or `< 32`-character `SESSION_SECRET` -> `loadConfig` throws `ConfigError` and exits non-zero (pinned in Task 1).
2. PostgreSQL unavailable at request time on `GET /health` -> returns `503` with `{ status: "error", db: "disconnected" }` instead of `500` or hanging (pinned in Task 4).
3. `Set-Cookie` header attributes from `POST /api/auth/login` -> verified for `HttpOnly`, `SameSite=Lax`, absent `Secure` in non-prod, and present `Secure` in `NODE_ENV=production` (pinned in Task 5).
4. Brute-force `POST /api/auth/login` behind reverse proxy (`X-Forwarded-For` with `trustProxy: true`) -> `(N+1)`th request from the same forwarded IP returns `429`, while a different forwarded IP still succeeds (pinned in Task 5).
5. Repeated execution of migrations and seed (`runMigrations` x2 + `seedUsers` x2) -> idempotent, exactly 4 rows in `users`, and fails explicitly if any `SEED_*_PASSWORD` env var is missing (pinned in Task 2 & Task 3).

---

## File Structure

- Create: `package.json`, `tsconfig.json`, `eslint.config.js`, `vitest.config.ts`, `.env.example`, `docker-compose.yml`, `.dockerignore`, `Dockerfile`
- Create: `migrations/001_init.sql`
- Create: `src/config.ts`, `src/db/pool.ts`, `src/db/migrate.ts`, `src/db/seed.ts`
- Create: `src/auth/password.ts`, `src/auth/session.ts`
- Create: `src/routes/health.ts`, `src/routes/auth.ts`
- Create: `src/app.ts`, `src/server.ts`, `src/worker.ts`
- Create: `tests/config.test.ts`, `tests/migrate.test.ts`, `tests/seed.test.ts`, `tests/health.test.ts`, `tests/auth.test.ts`, `tests/worker.test.ts`
- Create: `docs/DEPLOY.md`, `scripts/smoke.sh`
- Modify: `.github/workflows/ci.yml` (replace legacy P14 Next.js/Prisma workflow with P48 CI)
- Modify (on completion): `docs/agents/DECISIONS.md` (`D-001` status `PROPOSAL` -> `approved` after user approval), `docs/agents/ARCHITECTURE.md`, `docs/REQUIREMENTS.md` (`REQ-M10` updated with code/test links)

---

### Task 1: Project Scaffolding, Tooling Config & Strict Startup Configuration

**Files:**
- Create: `package.json`, `tsconfig.json`, `eslint.config.js`, `vitest.config.ts`, `.env.example`, `docker-compose.yml`
- Create: `src/config.ts`
- Test: `tests/config.test.ts`

**Interfaces:**
- Produces: `AppConfig`, `ConfigError`, `loadConfig(env?: NodeJS.ProcessEnv): AppConfig` in `src/config.ts`

- [ ] **Step 1: Initialize `package.json`, `tsconfig.json`, `eslint.config.js`, `vitest.config.ts`, `.env.example`, `docker-compose.yml`**

Scripts in `package.json`: `"build": "tsc -p tsconfig.json"`, `"start": "node dist/server.js"`, `"worker": "node dist/worker.js"`, `"migrate": "node dist/db/migrate.js"`, `"seed": "node dist/db/seed.js"`, `"lint": "eslint src tests"`, `"typecheck": "tsc --noEmit"`, `"test": "vitest run"`.
Dependencies: `fastify`, `@fastify/cookie`, `@fastify/formbody`, `@fastify/rate-limit`, `pg`, `ws`.
DevDependencies: `typescript`, `@types/node`, `@types/pg`, `@types/ws`, `vitest`, `eslint`, `@eslint/js`, `typescript-eslint`, `tsx`.
Install dependencies (`npm install`).

- [ ] **Step 2: Write the failing test in `tests/config.test.ts`**

```ts
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";

const validProdEnv = {
  NODE_ENV: "production",
  PORT: "8080",
  DATABASE_URL: "postgresql://postgres:pass@localhost:5432/p48",
  SESSION_SECRET: "a-very-long-production-secret-at-least-32-chars",
};

describe("loadConfig", () => {
  it("throws ConfigError in production when SESSION_SECRET is missing or whitespace", () => {
    expect(() => loadConfig({ ...validProdEnv, SESSION_SECRET: undefined })).toThrow(ConfigError);
    expect(() => loadConfig({ ...validProdEnv, SESSION_SECRET: "   " })).toThrow(ConfigError);
  });

  it("throws ConfigError in production when SESSION_SECRET is shorter than 32 chars", () => {
    expect(() => loadConfig({ ...validProdEnv, SESSION_SECRET: "too-short" })).toThrow(ConfigError);
  });

  it("throws ConfigError when DATABASE_URL is missing", () => {
    expect(() => loadConfig({ ...validProdEnv, DATABASE_URL: "" })).toThrow(ConfigError);
  });

  it("defaults port to 3000 and parses valid numeric ports", () => {
    const cfg = loadConfig({
      NODE_ENV: "development",
      DATABASE_URL: "postgresql://postgres:pass@localhost:5432/p48",
      SESSION_SECRET: "dev-secret-value",
    });
    expect(cfg.port).toBe(3000);
    expect(cfg.host).toBe("0.0.0.0");
    expect(cfg.isProduction).toBe(false);
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/config.test.ts`
Expected: FAIL because `src/config.ts` does not exist.

- [ ] **Step 4: Implement `ConfigError` and `loadConfig` in `src/config.ts`**

Export `interface AppConfig { nodeEnv: string; isProduction: boolean; host: "0.0.0.0"; port: number; databaseUrl: string; sessionSecret: string; loginRateLimitMax: number; workerIntervalMs: number; }`, `class ConfigError extends Error`, and `function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig`.
Reject missing `DATABASE_URL`, missing/blank `SESSION_SECRET`, and in `NODE_ENV === "production"` require `sessionSecret.length >= 32` (never provide a fallback secret).

- [ ] **Step 5: Run test and typecheck to verify they pass**

Run: `npx vitest run tests/config.test.ts && npm run typecheck`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json tsconfig.json eslint.config.js vitest.config.ts .env.example docker-compose.yml src/config.ts tests/config.test.ts
git commit -m "chore: scaffold TypeScript/Fastify project and strict startup config"
```

---

### Task 2: PostgreSQL Pool & Automated SQL Migrations

**Files:**
- Create: `migrations/001_init.sql`
- Create: `src/db/pool.ts`, `src/db/migrate.ts`
- Test: `tests/migrate.test.ts`

**Interfaces:**
- Consumes: `loadConfig` from `src/config.ts` (when `src/db/migrate.ts` is executed as CLI entrypoint)
- Produces: `createPool(databaseUrl: string): Pool` in `src/db/pool.ts`; `runMigrations(pool: Pool, migrationsDir?: string): Promise<string[]>` in `src/db/migrate.ts`

- [ ] **Step 1: Write `migrations/001_init.sql`**

Define `users` (`id UUID PRIMARY KEY DEFAULT gen_random_uuid()`, `email TEXT NOT NULL UNIQUE`, `name TEXT NOT NULL`, `role TEXT NOT NULL CHECK (role IN ('admin', 'supervizor', 'agent', 'vizitator'))`, `password_hash TEXT NOT NULL`, `is_active BOOLEAN NOT NULL DEFAULT TRUE`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`) and `sessions` (`id UUID PRIMARY KEY DEFAULT gen_random_uuid()`, `user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`, `token_hash TEXT NOT NULL UNIQUE`, `expires_at TIMESTAMPTZ NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`) plus `idx_sessions_user_id` and `idx_sessions_expires_at`.

- [ ] **Step 2: Write the failing test in `tests/migrate.test.ts`**

```ts
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { createPool } from "../src/db/pool.js";
import { runMigrations } from "../src/db/migrate.js";

const dbUrl = process.env.DATABASE_URL ?? "postgresql://postgres:postgrespassword@localhost:5432/p48_test";

describe("runMigrations", () => {
  let pool: Pool;
  beforeAll(() => { pool = createPool(dbUrl); });
  afterAll(async () => { await pool.end(); });

  it("applies 001_init.sql idempotently and enforces role CHECK constraint", async () => {
    await runMigrations(pool);
    const secondRun = await runMigrations(pool);
    expect(secondRun).toEqual([]);

    await expect(
      pool.query("INSERT INTO users (email, name, role, password_hash) VALUES ('bad@p48.local', 'Bad', 'invalid_role', 'x')")
    ).rejects.toThrow();
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/migrate.test.ts`
Expected: FAIL because `src/db/pool.ts` and `src/db/migrate.ts` do not exist.

- [ ] **Step 4: Implement `createPool` in `src/db/pool.ts` and `runMigrations` in `src/db/migrate.ts`**

Use `pg.Pool` in `src/db/pool.ts`. In `src/db/migrate.ts`: acquire `pg_advisory_lock(480001)` on a dedicated client, create `schema_migrations` if not exists, read sorted `*.sql` files from `migrationsDir` (default `path.resolve(process.cwd(), "migrations")`), execute unapplied files each inside `BEGIN ... COMMIT` (and `ROLLBACK` on error), insert filename into `schema_migrations`, and release `pg_advisory_unlock(480001)` in `finally`. Also add CLI entrypoint guard (`import.meta.url === pathToFileURL(process.argv[1]).href`) so `node dist/db/migrate.js` works standalone.

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/migrate.test.ts`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add migrations/001_init.sql src/db/pool.ts src/db/migrate.ts tests/migrate.test.ts
git commit -m "feat: add PostgreSQL pool and idempotent SQL migration runner"
```

---

### Task 3: Password Hashing (`scrypt`) & Idempotent Role Seeding

**Files:**
- Create: `src/auth/password.ts`, `src/db/seed.ts`
- Test: `tests/seed.test.ts`

**Interfaces:**
- Consumes: `createPool` from `src/db/pool.ts`, `runMigrations` from `src/db/migrate.ts`
- Produces: `hashPassword(plain: string): Promise<string>`, `verifyPassword(plain: string, storedHash: string): Promise<boolean>` in `src/auth/password.ts`; `SEED_ACCOUNTS`, `seedUsers(pool: Pool, env?: NodeJS.ProcessEnv): Promise<{ upserted: number }>` in `src/db/seed.ts`

- [ ] **Step 1: Write the failing test in `tests/seed.test.ts`**

```ts
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { createPool } from "../src/db/pool.js";
import { runMigrations } from "../src/db/migrate.js";
import { seedUsers } from "../src/db/seed.js";
import { verifyPassword } from "../src/auth/password.js";

const dbUrl = process.env.DATABASE_URL ?? "postgresql://postgres:postgrespassword@localhost:5432/p48_test";
const seedEnv = {
  SEED_ADMIN_PASSWORD: "AdminPassword!123",
  SEED_SUPERVISOR_PASSWORD: "SupervisorPassword!123",
  SEED_AGENT_PASSWORD: "AgentPassword!123",
  SEED_VISITOR_PASSWORD: "VisitorPassword!123",
};

describe("seedUsers", () => {
  let pool: Pool;
  beforeAll(async () => {
    pool = createPool(dbUrl);
    await runMigrations(pool);
  });
  afterAll(async () => { await pool.end(); });

  it("throws if any SEED_*_PASSWORD env var is missing", async () => {
    await expect(seedUsers(pool, { ...seedEnv, SEED_AGENT_PASSWORD: "" })).rejects.toThrow(/SEED_AGENT_PASSWORD/);
  });

  it("seeds all 4 roles idempotently with verifiable scrypt hashes", async () => {
    await seedUsers(pool, seedEnv);
    await seedUsers(pool, seedEnv);

    const { rows } = await pool.query<{ email: string; role: string; password_hash: string }>(
      "SELECT email, role, password_hash FROM users WHERE email LIKE '%@p48.local' ORDER BY role"
    );
    expect(rows.map((r) => r.role)).toEqual(["admin", "agent", "supervizor", "vizitator"]);
    const adminRow = rows.find((r) => r.role === "admin")!;
    expect(await verifyPassword(seedEnv.SEED_ADMIN_PASSWORD, adminRow.password_hash)).toBe(true);
    expect(await verifyPassword("wrong-password", adminRow.password_hash)).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/seed.test.ts`
Expected: FAIL because `src/auth/password.ts` and `src/db/seed.ts` do not exist.

- [ ] **Step 3: Implement `src/auth/password.ts` and `src/db/seed.ts`**

In `src/auth/password.ts`: use `node:crypto` `scrypt` with 16-byte random salt (`scrypt$<saltHex>$<derivedHex>`) and `timingSafeEqual` for verification.
In `src/db/seed.ts`: read `SEED_ADMIN_PASSWORD`, `SEED_SUPERVISOR_PASSWORD`, `SEED_AGENT_PASSWORD`, `SEED_VISITOR_PASSWORD` (throw explicit Error naming the missing variable if absent/blank), hash each password, and `INSERT INTO users ... ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name, role = EXCLUDED.role, password_hash = EXCLUDED.password_hash, is_active = TRUE, updated_at = NOW()`. Include CLI entrypoint guard so `node dist/db/seed.js` runs standalone.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/seed.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/auth/password.ts src/db/seed.ts tests/seed.test.ts
git commit -m "feat: add scrypt password hashing and idempotent 4-role seed"
```

---

### Task 4: Fastify App Factory, `GET /health` (200/503) & Server Entrypoint

**Files:**
- Create: `src/routes/health.ts`, `src/app.ts`, `src/server.ts`
- Test: `tests/health.test.ts`

**Interfaces:**
- Consumes: `AppConfig`, `loadConfig` from `src/config.ts`; `createPool` from `src/db/pool.ts`
- Produces: `registerHealthRoutes(app: FastifyInstance, pool: Pool): void` in `src/routes/health.ts`; `buildApp(deps: { config: AppConfig; pool: Pool }): Promise<FastifyInstance>` in `src/app.ts`

- [ ] **Step 1: Write the failing test in `tests/health.test.ts`**

```ts
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createPool } from "../src/db/pool.js";

const dbUrl = process.env.DATABASE_URL ?? "postgresql://postgres:postgrespassword@localhost:5432/p48_test";

describe("GET /health", () => {
  let pool: Pool;
  beforeAll(() => { pool = createPool(dbUrl); });
  afterAll(async () => { await pool.end(); });

  it("returns 200 with db=connected when PostgreSQL responds and enables trustProxy", async () => {
    const config = loadConfig({ DATABASE_URL: dbUrl, SESSION_SECRET: "test-secret-key-for-health-check-32chars" });
    const app = await buildApp({ config, pool });
    expect(app.initialConfig.trustProxy).toBe(true);

    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "ok", db: "connected" });
    await app.close();
  });

  it("returns 503 with db=disconnected when PostgreSQL query fails", async () => {
    const config = loadConfig({ DATABASE_URL: dbUrl, SESSION_SECRET: "test-secret-key-for-health-check-32chars" });
    const failingPool = { query: async () => { throw new Error("connection refused"); } } as unknown as Pool;
    const app = await buildApp({ config, pool: failingPool });

    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ status: "error", db: "disconnected" });
    await app.close();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/health.test.ts`
Expected: FAIL because `src/routes/health.ts` and `src/app.ts` do not exist.

- [ ] **Step 3: Implement `src/routes/health.ts`, `src/app.ts`, and `src/server.ts`**

- `src/routes/health.ts`: `GET /health` runs `await pool.query("SELECT 1")`, returns `200` `{ status: "ok", db: "connected", timestamp: new Date().toISOString() }`, or on error logs and returns `503` `{ status: "error", db: "disconnected", timestamp: new Date().toISOString() }`.
- `src/app.ts`: creates `Fastify({ logger: true, trustProxy: true })`, registers `@fastify/cookie`, `@fastify/formbody`, `@fastify/rate-limit` (`global: false`), health routes, and (in Task 5) auth routes.
- `src/server.ts`: calls `loadConfig()`, `createPool(config.databaseUrl)`, `buildApp({ config, pool })`, `await app.listen({ host: config.host, port: config.port })`, and handles `SIGINT`/`SIGTERM` by closing Fastify and `pool.end()`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/health.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/routes/health.ts src/app.ts src/server.ts tests/health.test.ts
git commit -m "feat: add Fastify app factory with trustProxy and PostgreSQL /health check"
```

---

### Task 5: Session Store, HTML `/login`, Rate-Limited `POST /api/auth/login` & Protected `GET /api/me`

**Files:**
- Create: `src/auth/session.ts`, `src/routes/auth.ts`
- Modify: `src/app.ts`
- Test: `tests/auth.test.ts`

**Interfaces:**
- Consumes: `verifyPassword` from `src/auth/password.ts`, `AppConfig` from `src/config.ts`
- Produces: `AuthUser`, `SESSION_COOKIE_NAME`, `hashSessionToken(rawToken: string, secret: string): string`, `createSession(pool: Pool, userId: string, secret: string): Promise<string>`, `getSessionUser(pool: Pool, rawToken: string, secret: string): Promise<AuthUser | null>`, `deleteSession(pool: Pool, rawToken: string, secret: string): Promise<void>` in `src/auth/session.ts`; `registerAuthRoutes(app: FastifyInstance, deps: { config: AppConfig; pool: Pool }): void` in `src/routes/auth.ts`

- [ ] **Step 1: Write the failing test in `tests/auth.test.ts`**

Cover all auth & Review Focus behaviors:
- `GET /login` returns `200` with `text/html` containing `<form` and `name="email"` and `name="password"`.
- `GET /api/me` without cookie returns `401`.
- `POST /api/auth/login` with invalid credentials returns `401`.
- `POST /api/auth/login` for each of the 4 seeded accounts (`admin@p48.local`, `supervizor@p48.local`, `agent@p48.local`, `vizitator@p48.local`) returns `200`, sets `p48_session` cookie with `HttpOnly` and `SameSite=Lax` (without `Secure` in `NODE_ENV=test`, and WITH `Secure` when `NODE_ENV=production`), and `GET /api/me` with that cookie returns `200` with matching `role`.
- `POST /api/auth/logout` clears the cookie and deletes the session so subsequent `GET /api/me` returns `401`.
- Rate limiting on `POST /api/auth/login` using `X-Forwarded-For` (`loginRateLimitMax: 3`): 4th attempt from `203.0.113.10` returns `429`, while an attempt from `203.0.113.11` is not blocked.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/auth.test.ts`
Expected: FAIL because `src/auth/session.ts` and `src/routes/auth.ts` do not exist.

- [ ] **Step 3: Implement `src/auth/session.ts`, `src/routes/auth.ts`, and wire into `src/app.ts`**

- `src/auth/session.ts`: `SESSION_COOKIE_NAME = "p48_session"`, 32-byte random token base64url, HMAC-SHA256 hash stored in `sessions` (`expires_at = NOW() + INTERVAL '7 days'`), lookup joins `users` where `is_active = TRUE` and `expires_at > NOW()`.
- `src/routes/auth.ts`:
  - `GET /login`: minimal clean HTML page with email/password inputs and JS `fetch('/api/auth/login', ...)` (also supports standard form post).
  - `POST /api/auth/login`: per-route `config: { rateLimit: { max: config.loginRateLimitMax, timeWindow: "1 minute" } }`, normalizes email (`trim().toLowerCase()`), performs dummy `verifyPassword` if user not found, sets `reply.setCookie(SESSION_COOKIE_NAME, rawToken, { httpOnly: true, sameSite: "lax", path: "/", secure: config.isProduction, maxAge: 60 * 60 * 24 * 7 })`.
  - `POST /api/auth/logout`: deletes session if cookie present, clears cookie, returns `200 { ok: true }`.
  - `GET /api/me`: reads `request.cookies[SESSION_COOKIE_NAME]`, validates via `getSessionUser`, returns `401` or `200 { user }`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/auth.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/auth/session.ts src/routes/auth.ts src/app.ts tests/auth.test.ts
git commit -m "feat: add session auth, /login page, rate-limited login, and /api/me"
```

---

### Task 6: Background Worker Skeleton (`npm run worker`)

**Files:**
- Create: `src/worker.ts`
- Test: `tests/worker.test.ts`

**Interfaces:**
- Consumes: `loadConfig` from `src/config.ts`, `createPool` from `src/db/pool.ts`
- Produces: `runWorkerTick(pool: Pool): Promise<{ prunedSessions: number }>`, `startWorker(deps: { config: AppConfig; pool: Pool }): Promise<{ stop: () => Promise<void> }>` in `src/worker.ts`

- [ ] **Step 1: Write the failing test in `tests/worker.test.ts`**

Insert one expired session (`expires_at = NOW() - INTERVAL '1 hour'`) and one active session (`expires_at = NOW() + INTERVAL '1 hour'`), call `runWorkerTick(pool)`, assert `prunedSessions >= 1` and only the active session remains. Also test `startWorker` + `stop()` resolves cleanly.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/worker.test.ts`
Expected: FAIL because `src/worker.ts` does not exist.

- [ ] **Step 3: Implement `src/worker.ts`**

`runWorkerTick(pool)` deletes `FROM sessions WHERE expires_at <= NOW()` and returns `{ prunedSessions: result.rowCount ?? 0 }`. `startWorker({ config, pool })` runs an initial tick, schedules `setInterval` at `config.workerIntervalMs` (default 60s), and returns `{ stop }` that clears the interval and closes gracefully on `SIGINT`/`SIGTERM`. Include CLI entrypoint guard so `npm run worker` (`node dist/worker.js`) runs standalone.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/worker.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/worker.ts tests/worker.test.ts
git commit -m "feat: add background worker skeleton for session cleanup and future jobs"
```

---

### Task 7: Multi-Stage Production `Dockerfile`, `docs/DEPLOY.md` & `scripts/smoke.sh`

**Files:**
- Create: `Dockerfile`, `.dockerignore`, `docs/DEPLOY.md`, `scripts/smoke.sh`

- [ ] **Step 1: Create `.dockerignore` and multi-stage `Dockerfile`**

- `builder` stage (`node:22-alpine`): `npm ci`, copy `tsconfig.json`, `src/`, `migrations/`, run `npm run build`, then `npm prune --omit=dev`.
- `runner` stage (`node:22-alpine`): `ENV NODE_ENV=production`, copy `package.json`, pruned `node_modules/`, `dist/`, `migrations/`, switch to `USER node`, `EXPOSE 3000`, `CMD ["sh", "-c", "node dist/db/migrate.js && node dist/db/seed.js && exec node dist/server.js"]`.

- [ ] **Step 2: Create `docs/DEPLOY.md`**

Document exact Railway setup steps:
1. Create Railway project + add PostgreSQL 16 service.
2. Create `web` service from GitHub repo (uses `Dockerfile`), attach `DATABASE_URL` reference, set `NODE_ENV=production`, `SESSION_SECRET` (32+ random bytes), `SEED_ADMIN_PASSWORD`, `SEED_SUPERVISOR_PASSWORD`, `SEED_AGENT_PASSWORD`, `SEED_VISITOR_PASSWORD`, configure Healthcheck Path `/health`.
3. Create `worker` service from the same GitHub repo/`Dockerfile`, override Start Command to `npm run worker`, share `DATABASE_URL` and `SESSION_SECRET`.
4. Verify live deployment with `./scripts/smoke.sh https://<your-railway-domain>`.

- [ ] **Step 3: Create executable `scripts/smoke.sh`**

Takes `<BASE_URL>` as `$1` (reads passwords from `SEED_*_PASSWORD` env vars, failing cleanly if missing). Checks and prints `PASS` / `FAIL` per line for:
1. `GET /health` -> HTTP `200`
2. `GET /login` -> HTTP `200`
3. `GET /api/me` (unauthenticated) -> HTTP `401`
4. `POST /api/auth/login` + `GET /api/me` (with cookie jar) for each of the 4 accounts (`admin@p48.local`, `supervizor@p48.local`, `agent@p48.local`, `vizitator@p48.local`) -> HTTP `200` and matching role.
Exits non-zero if any check fails.

- [ ] **Step 4: Verify syntax and smoke script locally**

Run: `chmod +x scripts/smoke.sh && bash -n scripts/smoke.sh`
And if Docker daemon is available, run `docker build -t p48-live-chat:test .` and run `scripts/smoke.sh` against a local test instance.

- [ ] **Step 5: Commit**

```bash
git add Dockerfile .dockerignore docs/DEPLOY.md scripts/smoke.sh
git commit -m "chore: add multi-stage Dockerfile, Railway deploy guide, and smoke test script"
```

---

### Task 8: GitHub Actions CI (`.github/workflows/ci.yml`) & Ledger Sync

**Files:**
- Modify: `.github/workflows/ci.yml`
- Modify: `docs/agents/DECISIONS.md` (after user approval of `D-001`), `docs/agents/ARCHITECTURE.md`, `docs/REQUIREMENTS.md`

- [ ] **Step 1: Update `.github/workflows/ci.yml`**

Configure `on: [push (main), pull_request (main)]`, `services.postgres` (`image: postgres:16`, healthcheck `pg_isready`), Node `22`, `npm ci`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm audit --omit=dev`, and `python3 docs/agents/tools/ledger-lint.py`.

- [ ] **Step 2: Run full local verification suite**

Run:
```bash
npm run lint && npm run typecheck && npm test && npm run build && npm audit --omit=dev && python3 docs/agents/tools/ledger-lint.py
```
Expected: All commands exit `0` with zero errors.

- [ ] **Step 3: Update `docs/agents/ARCHITECTURE.md` and `docs/REQUIREMENTS.md`**

Document the new module structure in `docs/agents/ARCHITECTURE.md` and update `REQ-M10` in `docs/REQUIREMENTS.md` with links to `src/routes/auth.ts`, `src/db/seed.ts`, and `tests/auth.test.ts` (status `IN_PROGRESS` until full RBAC on console routes is added).

- [ ] **Step 4: Commit**

```bash
git add .github/workflows/ci.yml docs/agents/ARCHITECTURE.md docs/REQUIREMENTS.md
git commit -m "ci: configure day-1 GitHub Actions workflow with postgres:16 and ledger lint"
```
