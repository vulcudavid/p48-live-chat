# SUBMISSION.md — P48 · Live chat de suport cu consolă de agenți

- **Live URL (Railway):** `https://p48-live-chat-production.up.railway.app`
- **Repository GitHub:** `https://github.com/vulcudavid/p48-live-chat`
- **Client real (Pilot):** Administrator aplicație management resurse cămin — `https://app-camin-rehearsal.vercel.app` (detalii în [`INTERVIEW.md`](./INTERVIEW.md) și [`PILOT.md`](./PILOT.md))
- **Conturi de test (seed idempotent, parole configurate prin variabilele `SEED_*_PASSWORD`):**
  - `admin@p48.local` (`admin`)
  - `supervizor@p48.local` (`supervizor`)
  - `agent@p48.local` (`agent`)
  - `agent2@camin.local` (`agent` — al doilea agent din pilot)
  - `vizitator@p48.local` (`vizitator`)
- **Pornire locală:**
  ```bash
  docker compose up -d && cp .env.example .env && npm install && npm run build && npm run migrate && npm run seed && npm start
  ```
- **Rulare teste automate:**
  ```bash
  npm test
  ```
- **Variabilele proiectului:**
  - Site pilot & agenți: `https://app-camin-rehearsal.vercel.app`, `agent@p48.local`, `agent2@camin.local`.
  - Categorii / competențe: `Echipamente de rezervat`, `Consumabile`, `Obiecte generale`; priorități: `urgentă`, `normală`, `scăzută`.
  - Praguri SLA: în curs de configurare în modulul `REQ-M08`.

---

## Self-check Definition of Done

| ID | Cerință DoD (P48) | Status | Dovadă / Ce urmează |
|---|---|---|---|
| `REQ-D01` | Widget-ul a rulat pe un site real minim 10 zile, cu minim 2 agenți reali și conversații reale anonimizate (`PILOT.md`) | `PARTIAL` | Pilotul a pornit pe `2026-12-09` (Ziua 1 / minim 10 în [`PILOT.md`](./PILOT.md) cu intrarea `PILOT-001`); continuă colectarea zilnică până la minim 10 zile. |
| `REQ-D02` | Ordonarea și deduplicarea mesajelor au minim 6 teste automate, inclusiv reconectare | `OK` | 7 teste dedicate în [`tests/ordering-and-concurrency.test.ts`](./tests/ordering-and-concurrency.test.ts) (ordonare paralelă `seq`, deduplicare `client_msg_id` pe REST și WS, reconectare `chat:sync`, coadă offline, cursă paralelă `claim` între 2 agenți și izolare `seq` per conversație) + [`tests/conversations.test.ts`](./tests/conversations.test.ts). |
| `REQ-D03` | Un agent deconectat e scos din rutare și conversațiile lui sunt preluate (test cu timp simulat) | `OK` | Monitorizare heartbeat cu `Clock` injectabil (`src/chat/presence-monitor.ts`), redistribuire automată fără pierdere de context cu mesaj sistem („Te-am transferat la ...”) și test cu timp simulat pe PostgreSQL în [`tests/failover-simulated-time.test.ts`](./tests/failover-simulated-time.test.ts) + [`tests/heartbeat-presence.test.ts`](./tests/heartbeat-presence.test.ts). |
| `REQ-D04` | Conversația offline devine tichet și primește răspuns prin email (demonstrabil) | `OK` | Flux complet de tichet offline (`POST /api/widget/offline-tickets` când `isOffline: true`), confirmare email și răspuns automat pe email din `/dashboard` (SMTP + fallback `email_outbox` în DB), demonstrat E2E în [`tests/offline-tickets.test.ts`](./tests/offline-tickets.test.ts) și [`tests/email-service.test.ts`](./tests/email-service.test.ts). |
| `REQ-D05` | Persoana care răspundea înainte a folosit consola; interviul și feedback-ul sunt în `INTERVIEW.md` | `OK` | Interviu complet cu administratorul aplicației pilot în [`INTERVIEW.md`](./INTERVIEW.md) (`2026-12-07`), acord explicit (Pasul C) și dovezi screenshot în `docs/evidence/interview-proof-1.png` și `interview-proof-2.png`. |

---

## Ce nu am terminat și de ce

- **Widget avansat (`REQ-M02`)**: indicator „agentul scrie”, confirmare de livrare/citire și atașare fișiere — prioritizat după stabilizarea coordonării multi-agent.
- **Rutare pură, coadă prioritară și estimare așteptare (`REQ-M05`, `REQ-T04`, `REQ-W03`, `REQ-W04`)**: urmează imediat după închiderea coordonării multi-agent.
- **Timeout prezență agent cu timp simulat & preluare fără pierdere de context (`REQ-T02`, `REQ-W02`)**: urmează odată cu job-ul de worker pentru expirarea prezenței.
- **Offline ticketing + email, transcrieri, SLA și analize (`REQ-M06`, `REQ-M07`, `REQ-M08`, `REQ-M09`)**: planificate în modulele următoare, conform [`docs/REQUIREMENTS.md`](./docs/REQUIREMENTS.md).
- **Durata pilotului (`REQ-D01`)**: pilotul a început pe `2026-12-09` și necesită minim 10 zile calendaristice de rulare live.

---

## Cum verifici twist-ul în 2 minute

1. **Verificare automată pe PostgreSQL 16**:
   ```bash
   docker compose up -d
   npm test
   ```
   - [`tests/conversations.test.ts`](./tests/conversations.test.ts) verifică deduplicarea pe `client_msg_id`, ordonarea `seq` per conversație și resincronizarea `chat:sync` la reconectare WebSocket.
   - [`tests/agent-coordination.test.ts`](./tests/agent-coordination.test.ts) verifică prezența agenților, limita `max_concurrent_chats`, claim-ul exclusiv (`409 Conflict` pentru al doilea agent), transferul și izolarea completă a notelor interne (`internal_note`) față de `/api/widget/*` și WebSocket-ul vizitatorului.
2. **Verificare manuală rapidă**:
   - Deschide `http://localhost:3000/dashboard` în două ferestre (autentificat cu `agent@p48.local` și `agent2@camin.local`) și `examples/widget-demo.html` pentru vizitator.
   - Trimite un mesaj din widget, preia conversația cu Agent 1 („Preia conversația”), observă blocarea răspunsului public la Agent 2 și trimite o „Notă internă” (vizibilă doar în consolă, invizibilă în widget), apoi transferă conversația către Agent 2.
