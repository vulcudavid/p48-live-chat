# Matrice de Trasabilitate a Cerințelor (P48)

Sursă: [`docs/brief.md`](./brief.md) — **P48 · Live chat de suport cu consolă de agenți**.

> **Legendă status:** `TODO` | `IN_PROGRESS` | `DONE`

## 1. Cerințe funcționale (Must)

| ID | requirement | status | code | test | live proof |
|---|---|---|---|---|---|
| REQ-M01 | Widget încorporabil printr-un singur tag `<script>`, cu identificare opțională a vizitatorului și istoric per vizitator (cookie / cont) | DONE | `src/ui/widget-bundle.ts`, `src/routes/widget.ts`, `src/chat/service.ts`, `src/routes/conversations.ts`, `src/ui/dashboard-html.ts`, `examples/widget-demo.html` | `tests/conversations.test.ts`, `tests/visitor-history.test.ts` | `GET /api/widget/history`, `visitorName` opțional + `visitorHistory` în `/dashboard` |
| REQ-M02 | Widget: indicator „agentul scrie”, confirmare de livrare / citire și suport pentru fișiere | TODO | — | — | — |
| REQ-M03 | Consola de agenți: conversații active, coada de așteptare, prezență (`online` / `ocupat` / `pauză`) și limita de conversații simultane per agent | DONE | `migrations/003_agent_presence_and_notes.sql`, `src/chat/service.ts`, `src/routes/conversations.ts`, `src/ui/dashboard-html.ts`, `src/chat/realtime.ts` | `tests/conversations.test.ts`, `tests/agent-coordination.test.ts` | `PATCH /api/agents/me/presence`, `POST /api/conversations/:id/claim`, `GET /api/agents` + UI `/dashboard` |
| REQ-M04 | Consola de agenți: răspunsuri predefinite cu variabile, note interne și transfer la alt agent sau departament | DONE | `migrations/003_agent_presence_and_notes.sql`, `src/db/seed-workspace.ts`, `src/chat/service.ts`, `src/routes/conversations.ts`, `src/routes/widget.ts`, `src/ui/dashboard-html.ts` | `tests/conversations.test.ts`, `tests/agent-coordination.test.ts` | `POST /api/conversations/:id/transfer`, `internal_note` izolat de `/api/widget/*` & WS vizitator, variabile `{{agent_name}}`/`{{category}}` |
| REQ-M05 | Rutare pe departament / competență (din pagina de unde scrie vizitatorul sau din întrebarea inițială) și pe încărcare (cel mai puțin ocupat), cu fallback în coadă și timp estimat afișat vizitatorului | DONE | `migrations/004_routing_and_queue.sql`, `src/chat/router.ts`, `src/chat/service.ts`, `src/routes/widget.ts`, `src/ui/widget-bundle.ts` | `tests/router.test.ts`, `tests/routing-integration.test.ts` | `POST /api/widget/conversations` (`routing` fără date interne agenți) + banner estimare în `/widget.js` |
| REQ-M06 | Offline: în afara programului sau fără agenți disponibili, conversația devine tichet cu email de confirmare; agentul răspunde din consolă și vizitatorul primește email | DONE | `migrations/006_offline_tickets_and_email.sql`, `src/notifications/email.ts`, `src/chat/service.ts`, `src/routes/widget.ts`, `src/routes/conversations.ts`, `src/ui/widget-bundle.ts`, `src/ui/dashboard-html.ts` | `tests/email-service.test.ts`, `tests/offline-tickets.test.ts` | `POST /api/widget/offline-tickets` (`isOffline`), `email_outbox` / SMTP + răspuns automat pe email la reply din `/dashboard` |
| REQ-M07 | Transcrieri & istoric: transcrieri trimise pe email la cerere, evaluarea conversației de către vizitator și căutare în istoric | TODO | — | — | — |
| REQ-M08 | SLA: timp de prim răspuns și de rezolvare, alerte către supervizor la depășire și raport pe agent / zi / oră | TODO | — | — | — |
| REQ-M09 | Analize: întrebări frecvente (grupare pe cuvinte-cheie), ore de vârf și rata de conversații abandonate | TODO | — | — | — |
| REQ-M10 | Roluri și control acces: `vizitator`, `agent`, `supervizor`, `admin` | DONE | `migrations/001_init.sql`, `src/db/seed.ts`, `src/routes/auth.ts` | `tests/seed.test.ts`, `tests/auth.test.ts` | `https://p48-live-chat-production.up.railway.app` (`/health` 200 DB real, `/login` + 4 roluri `PASS` în `scripts/smoke.sh`, `worker` Online, CI verde pe `main`) |

## 2. Cerințe tehnice specifice

| ID | requirement | status | code | test | live proof |
|---|---|---|---|---|---|
| REQ-T01 | Transport în timp real (WebSocket) cu reconectare și resincronizare (mesajele trimise offline se livrează o dată, în ordine); test de ordonare cu mesaje sosite dezordonat | DONE | `src/chat/realtime.ts`, `src/chat/service.ts` | `tests/conversations.test.ts`, `tests/ordering-and-concurrency.test.ts` | `chat:sync` + backoff WS + 7 teste dedicate PostgreSQL |
| REQ-T02 | Prezența agenților consistentă (un agent deconectat brusc e scos din rutare după un timeout, iar conversațiile lui sunt redistribuite); test cu timp simulat | DONE | `migrations/005_agent_heartbeat.sql`, `src/chat/presence-monitor.ts`, `src/worker.ts`, `src/chat/realtime.ts`, `src/routes/conversations.ts` | `tests/heartbeat-presence.test.ts`, `tests/failover-simulated-time.test.ts` | `Clock` injectabil + `POST /api/agents/me/heartbeat` + WS `agent:heartbeat` + evicție în `pauză` |
| REQ-T03 | Izolare & securitate widget: izolat de pagina gazdă (`iframe` sau `shadow DOM`), sub 50 KB, încărcare CSP-friendly, fără date sensibile stocate în `localStorage` | DONE | `src/ui/widget-bundle.ts`, `src/chat/origins.ts`, `src/chat/sanitize.ts`, `src/routes/widget.ts`, `src/ui/dashboard-html.ts` | `tests/origins.test.ts`, `tests/conversations.test.ts`, `tests/widget-security.test.ts` | `/widget.js` < 50 KB, rate-limit `/api/widget/*`, sanitizare anti-XSS, zero date sensibile în `localStorage` |
| REQ-T04 | Rutare pură: rutarea este o funcție pură peste starea agenților și a cozii, testată automat | DONE | `src/chat/router.ts` (`routeConversation`, `sortQueueEntries`, `estimateWaitTimeSeconds`) | `tests/router.test.ts` (8 teste unitare) | Funcție pură fără I/O sau mutații (`D-004`) |

## 3. Reguli Twist

| ID | requirement | status | code | test | live proof |
|---|---|---|---|---|---|
| REQ-W01 | Ordonare și deduplicare pe bază de ID de mesaj și secvență per conversație (nu timestamp de client) | DONE | `migrations/002_conversations_and_widget.sql`, `src/chat/service.ts` | `tests/conversations.test.ts`, `tests/ordering-and-concurrency.test.ts` | `SELECT ... FOR UPDATE` + `seq` monotonic + unicitate `(conversation_id, client_msg_id)` |
| REQ-W02 | Preluarea conversațiilor unui agent deconectat fără pierderea contextului (vizitatorul vede „te-am transferat la...”) | DONE | `src/chat/service.ts` (`reassignAgentConversationsTx`), `src/chat/presence-monitor.ts` | `tests/failover-simulated-time.test.ts` | Mesaj sistem „Te-am transferat la [Nume Agent] pentru a continua discuția.” + istoric intact (`internal_note` izolat) |
| REQ-W03 | Coada corectă: FIFO cu prioritate pentru revenirile aceluiași vizitator și pentru paginile de checkout | DONE | `src/chat/router.ts` (`sortQueueEntries`, `isPriorityPage`), `src/chat/service.ts` | `tests/router.test.ts`, `tests/routing-integration.test.ts` | Prioritizare `urgentă` + revenire vizitator + pagini checkout/plată/urgente + FIFO |
| REQ-W04 | Estimarea timpului de așteptare învățată din istoricul real | DONE | `migrations/004_routing_and_queue.sql` (`first_agent_response_at`), `src/chat/router.ts` (`estimateWaitTimeSeconds`), `src/chat/service.ts` | `tests/router.test.ts`, `tests/routing-integration.test.ts` | Medie ponderată pe recență din timpii reali de prim răspuns în PostgreSQL |

## 4. Definition of Done (DoD)

| ID | requirement | status | code | test | live proof |
|---|---|---|---|---|---|
| REQ-D01 | Widget-ul a rulat pe un site real minim 10 zile, cu minim 2 agenți reali și conversații reale anonimizate (`PILOT.md`) | TODO | — | — | — |
| REQ-D02 | Ordonarea și deduplicarea mesajelor au minim 6 teste automate, inclusiv reconectare | DONE | `src/chat/service.ts`, `src/chat/realtime.ts` | `tests/ordering-and-concurrency.test.ts` (7 teste), `tests/conversations.test.ts` | 7 teste automate pe PostgreSQL 16 (ordonare paralelă `seq`, dedup REST & WS, `chat:sync`, offline queue, race condition `claim`) |
| REQ-D03 | Un agent deconectat e scos din rutare și conversațiile lui sunt preluate (test cu timp simulat) | DONE | `src/chat/presence-monitor.ts`, `src/chat/service.ts`, `src/worker.ts` | `tests/failover-simulated-time.test.ts`, `tests/heartbeat-presence.test.ts` | Test cu timp simulat pe PostgreSQL 16 (timeout, evicție din rutare, failover + mesaj sistem + fallback în coadă) |
| REQ-D04 | Conversația offline devine tichet și primește răspuns prin email (demonstrabil) | DONE | `src/notifications/email.ts`, `src/routes/widget.ts`, `src/routes/conversations.ts` | `tests/offline-tickets.test.ts`, `tests/email-service.test.ts` | E2E pe PostgreSQL: tichet `offline_ticket`, confirmare email, reply agent pe email, protecție anti header-injection & rate-limit |
| REQ-D05 | Persoana care răspundea înainte a folosit consola; interviul și feedback-ul sunt în `INTERVIEW.md` | DONE | `INTERVIEW.md`, `docs/evidence/interview-proof-1.png`, `docs/evidence/interview-proof-2.png` | — | Interviu complet cu administratorul `https://app-camin-rehearsal.vercel.app` (2026-12-07) + acord explicit + dovezi screenshot (2026-12-09) |
