# ARCHITECTURE.md — Arhitectura Tehnică P48

## 1. Prezentare Generală

**P48 · Live chat de suport cu consolă de agenți** — rulează pe **Node.js 22 LTS + TypeScript (ESM) + Fastify v5 + PostgreSQL 16 (`pg`) + `ws`**, împachetat într-un `Dockerfile` multi-stage pentru serviciile Railway `web` și `worker` (`D-001`).

---

## 2. Module Cheie & Responsabilități

| Modul / Fișier | Responsabilitate |
|---|---|
| `src/config.ts` | Validare strictă a variabilelor de mediu la pornire (`SESSION_SECRET`, `DATABASE_URL`, `PORT`), fără fallback-uri hardcodate |
| `src/db/pool.ts` | Factory pentru `pg.Pool` cu suport opțional `DATABASE_SSL=true` |
| `src/db/migrate.ts`, `migrations/001_init.sql`, `migrations/002_conversations_and_widget.sql` | Runner tranzacțional de migrări SQL cu advisory lock (`pg_advisory_lock`) și schema completă (auth + conversații + widget + canned responses) |
| `src/db/seed.ts`, `src/db/seed-workspace.ts` | Seed idempotent pentru cele 4 roluri (`admin`, `supervizor`, `agent`, `vizitator`), workspace-ul `camin-pilot`, `agent2@camin.local` și cele 3 răspunsuri rapide |
| `src/chat/origins.ts` | Validare strictă a originilor permise (`https://app-camin-rehearsal.vercel.app`, `localhost:*`) și headere CORS pentru widget |
| `src/chat/service.ts` | Serviciu conversații persistente, `seq` monotonic per conversație, deduplicare `client_msg_id`, prioritizare (`urgentă`/`normală`/`scăzută`) și `canned_responses` |
| `src/chat/realtime.ts` | Hub WebSocket nativ (`/ws`) cu autentificare cookie (agenți) și token+Origin (vizitatori), `chat:send`, `chat:sync`, broadcast |
| `src/ui/widget-bundle.ts`, `src/routes/widget.ts` | Bundle JS `<50 KB` cu Shadow DOM (`GET /widget.js`), persistare în `localStorage` și API widget (`/api/widget/*`) |
| `src/ui/dashboard-html.ts`, `src/routes/dashboard.ts`, `src/routes/conversations.ts` | Consola de agenți (`GET /dashboard`) cu filtrare status/prioritate, răspunsuri rapide 1-click și API `/api/conversations` |
| `examples/widget-demo.html` | Pagină HTML externă de test local pentru widget-ul Shadow DOM |
| `src/auth/password.ts` | Hashing parole cu `crypto.scrypt` + salt aleatoriu și verificare `timingSafeEqual` |
| `src/auth/session.ts` | Sesiuni server-side în PostgreSQL cu token opac hash-uit `HMAC-SHA256(SESSION_SECRET, token)` |
| `src/routes/health.ts` | `GET /health` cu query real `SELECT 1` (`200` / `503`) |
| `src/routes/auth.ts` | Pagină HTML `GET /login`, `POST /api/auth/login` (rate-limited), `POST /api/auth/logout`, `GET /api/me` |
| `src/app.ts`, `src/server.ts` | Configurare Fastify (`trustProxy: true`, cookie, formbody, rate-limit) și entrypoint HTTP `0.0.0.0:$PORT` |
| `src/worker.ts` | Proces de fundal (`npm run worker`) pentru curățarea sesiunilor expirate și job-uri viitoare |
| `scripts/smoke.sh` | Verificare automată end-to-end a instanței live (`/health`, `/login`, `/api/me`, cele 4 roluri) |

---

## 3. Suite de Teste Automate

| Suită | Acoperire |
|---|---|
| `tests/config.test.ts` | Validare fail-fast la pornire (`SESSION_SECRET`, `DATABASE_URL`, `PORT`) |
| `tests/migrate.test.ts` | Aplicare idempotentă `001_init.sql` și constrângeri `CHECK` pe PostgreSQL 16 |
| `tests/seed.test.ts` | Seed idempotent pentru cele 4 roluri, verificare `scrypt` și eroare la variabile lipsă |
| `tests/health.test.ts` | `GET /health` (`200` conectat / `503` deconectat) |
| `tests/auth.test.ts` | `/login`, `/api/me` (`401`/`200`), atribute cookie (`HttpOnly`, `SameSite=Lax`, `Secure` în prod), logout, rate limit `X-Forwarded-For` |
| `tests/worker.test.ts` | Curățare sesiuni expirate și oprire grațioasă worker |
| `tests/origins.test.ts` | Validare allowlist origini (`https://app-camin-rehearsal.vercel.app`, `localhost:*`, respingere spoofing) |
| `tests/conversations.test.ts` | Flux complet Modul 1 + Widget MVP: seed pilot, `/widget.js` <50 KB, CORS/Origin allowlist, conversații offline, deduplicare, multi-agent, WS live & `chat:sync` |
