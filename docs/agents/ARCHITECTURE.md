# ARCHITECTURE.md — Arhitectura Tehnică P48

## 1. Prezentare Generală

**P48 · Live chat de suport cu consolă de agenți** — rulează pe **Node.js 22 LTS + TypeScript (ESM) + Fastify v5 + PostgreSQL 16 (`pg`) + `ws`**, împachetat într-un `Dockerfile` multi-stage pentru serviciile Railway `web` și `worker` (`D-001`).

---

## 2. Module Cheie & Responsabilități

| Modul / Fișier | Responsabilitate |
|---|---|
| `src/config.ts` | Validare strictă a variabilelor de mediu la pornire (`SESSION_SECRET`, `DATABASE_URL`, `PORT`), fără fallback-uri hardcodate |
| `src/db/pool.ts` | Factory pentru `pg.Pool` cu suport opțional `DATABASE_SSL=true` |
| `src/db/migrate.ts`, `migrations/001_init.sql`, `migrations/002_conversations_and_widget.sql`, `migrations/003_agent_presence_and_notes.sql`, `migrations/004_routing_and_queue.sql`, `migrations/005_agent_heartbeat.sql`, `migrations/006_offline_tickets_and_email.sql` | Runner tranzacțional de migrări SQL cu advisory lock (`pg_advisory_lock`) și schema completă (auth + conversații + widget + canned responses + prezență agenți + `internal_note` + `skills` + `first_agent_response_at` + `last_heartbeat_at` + `offline_ticket` + `email_outbox`) |
| `src/db/seed.ts`, `src/db/seed-workspace.ts` | Seed idempotent pentru cele 4 roluri (`admin`, `supervizor`, `agent`, `vizitator`), workspace-ul `camin-pilot`, `agent2@camin.local` și cele 3 răspunsuri rapide |
| `src/chat/origins.ts` | Validare strictă a originilor permise (`https://app-camin-rehearsal.vercel.app`, `localhost:*`) și headere CORS pentru widget |
| `src/chat/presence-monitor.ts` | Monitorizare heartbeat agenți cu `Clock` injectabil, evicție la timeout (`pauză`) și failover automat al conversațiilor active |
| `src/notifications/email.ts` | Serviciu email (client SMTP nativ configurabil + fallback `email_outbox` în PostgreSQL) și validare strictă anti header-injection |
| `src/chat/router.ts` | Funcție pură fără efecte secundare pentru rutare (departament/competențe/încărcare), coadă FIFO prioritară și estimare timp de așteptare din istoric |
| `src/chat/sanitize.ts` | Sanitizare strictă anti-XSS (`sanitizeText`: eliminare caractere de control, `<script>`/`<style>` și tag-uri HTML) pe mesaje și metadate |
| `src/chat/service.ts` | Serviciu conversații persistente, `seq` monotonic per conversație, deduplicare `client_msg_id`, prezență agenți (`online`/`ocupat`/`pauză`), claim exclusiv cu limită simultană, transfer, `internal_note` și `canned_responses` cu variabile |
| `src/chat/realtime.ts` | Hub WebSocket nativ (`/ws`) cu autentificare cookie (agenți) și token+Origin (vizitatori), `chat:send`, `chat:sync`, `presence:updated`, filtrare `internal_note` față de vizitatori |
| `src/ui/widget-bundle.ts`, `src/routes/widget.ts` | Bundle JS `<50 KB` cu Shadow DOM (`GET /widget.js`), persistare în `localStorage` și API widget (`/api/widget/*`, fără `internal_note`) |
| `src/ui/dashboard-html.ts`, `src/routes/dashboard.ts`, `src/routes/conversations.ts` | Consola de agenți (`GET /dashboard`) cu prezență, claim, transfer, note interne, răspunsuri rapide cu variabile (`{{agent_name}}`, `{{category}}`) și API `/api/conversations`, `/api/agents` |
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
| `tests/agent-coordination.test.ts` | Teste PostgreSQL pentru prezență agenți, limită `max_concurrent_chats`, claim exclusiv, blocare răspuns coleg, transfer, izolare `internal_note` și variabile `canned_responses` |
| `tests/widget-security.test.ts` | Teste de securitate widget: buget `<50 KB`, zero date sensibile în `localStorage`, rate-limiting `/api/widget/*` și sanitizare anti-XSS |
| `tests/visitor-history.test.ts` | Teste pentru identificarea opțională a vizitatorului (`visitorName`) și istoricul conversațiilor în widget (`/api/widget/history`) și dashboard |
| `tests/ordering-and-concurrency.test.ts` | 7 teste PostgreSQL dedicate pentru ordonare `seq`, deduplicare paralelă `client_msg_id` (REST & WS), `chat:sync`, coadă offline și cursă paralelă `claim` |
| `tests/router.test.ts` | 8 teste unitare pentru funcția pură de rutare, coadă FIFO prioritară și estimare din istoric (`REQ-T04`, `REQ-W03`, `REQ-W04`) |
| `tests/routing-integration.test.ts` | Teste PostgreSQL pentru rutare pe departament/încărcare, fallback în coadă, prioritate revenire vizitator, estimare din istoric și izolare date agenți în widget |
| `tests/heartbeat-presence.test.ts` | Teste PostgreSQL pentru heartbeat (`POST /api/agents/me/heartbeat`) și evicție la timeout cu `Clock` injectabil (`REQ-T02`) |
| `tests/failover-simulated-time.test.ts` | Test cu timp simulat pe PostgreSQL pentru deconectare bruscă, evicție din rutare și failover fără pierdere de context cu mesaj sistem (`REQ-W02`, `REQ-D03`) |
| `tests/email-service.test.ts` | Teste pentru validarea strictă email (anti header-injection) și persistarea în `email_outbox` (`D-005`) |
| `tests/offline-tickets.test.ts` | Teste E2E pe PostgreSQL pentru `isOffline`, creare `offline_ticket`, confirmare email, răspuns agent pe email și rate-limit (`REQ-M06`, `REQ-D04`) |
