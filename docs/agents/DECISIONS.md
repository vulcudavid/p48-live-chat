# Registrul de Decizii de Arhitectură (ADR)

Registrul deciziilor de arhitectură pentru proiectul **P48 · Live chat de suport cu consolă de agenți**.

> **Format obligatoriu** (validat de `docs/agents/tools/ledger-lint.py`):
> - Titlu: `## ADR-NNN: Titlu scurt` (sau `## D-NNN: Titlu scurt`)
> - Câmpuri: `Data`, `Status` (`PROPOSAL` -> `approved` | `superseded`), `Autor`

---

## ADR-000: Inițializare registru de decizii (P48)

- **Data**: 2026-12-05
- **Status**: approved
- **Autor**: Echipa P48

### 1. Context
Repository-ul a fost inițializat din scheletul de documentație pentru proiectul **P48 · Live chat de suport cu consolă de agenți**, cu registrul curățat de deciziile proiectului anterior.

### 2. Decizia Adoptată
Toate deciziile de arhitectură și tehnice pentru modulele P48 vor fi înregistrate cronologic în acest fișier începând cu `ADR-001`, urmând ciclul `PROPOSAL` -> `approved` după fazele de `brainstorming` și `writing-plans`.

---

## D-001: Stack tehnic, schelet de producție Railway (web + worker) și CI inițial (Pasul A & B)

- **Data**: 2026-12-06
- **Status**: approved
- **Autor**: Agent AI / Echipa P48

### 1. Context
Proiectul **P48 · Live chat de suport cu consolă de agenți** necesită comunicare bidirecțională WebSocket stateful, prezență consistentă a agenților cu timeout și redistribuire, cozi prioritare, SLA/alerte periodice, widget izolat `<50 KB`, și livrare continuă live pe Railway + CI cu PostgreSQL real din ziua 1.

### 2. Alternative Analizate
- **Opțiunea A (Aleasă)**: **Node.js 22 LTS + TypeScript (ESM strict) + Fastify v5 + PostgreSQL 16 (`pg` + migrări SQL brute versionate) + `ws` + hosting Railway cu serviciu `web` și serviciu `worker` din același Dockerfile multi-stage**. Oferă control direct asupra serverului HTTP/WS, imagini Docker mici fără binare native grele (`crypto.scrypt` nativ pentru parole), pornire rapidă, zero overhead ORM și separare curată a job-urilor de fundal (timeout prezență, SLA, curățare sesiuni, email tichete offline).
- **Opțiunea B (Respinsă)**: Next.js full-stack + Prisma. Next.js nu este optim pentru servere WebSocket long-lived stateful cu reconectare/resincronizare și adaugă binare native Prisma + dimensiune mare de bundle și dependențe suplimentare nenecesare pentru widget `<50 KB`.
- **Opțiunea C (Respinsă)**: Express + Drizzle/Sequelize + un singur proces fără worker. Express are suport TypeScript/schema/performanță mai slab decât Fastify; rularea job-urilor de fundal în același proces cu HTTP/WS complică scalarea și izolarea erorilor.

### 3. Decizia Propusă
- **Runtime & Limbaj**: Node.js 22 LTS (`node:22-alpine` în Docker, `node-version: 22` în CI), TypeScript 5 (`strict: true`, `module: NodeNext`, ESM).
- **Server HTTP & WS**: Fastify v5 (`trustProxy: true`, listen pe `0.0.0.0` și `process.env.PORT || 3000`), `@fastify/cookie`, `@fastify/formbody`, `@fastify/rate-limit`, `ws` (pentru transportul real-time din modulele următoare).
- **Bază de date & Migrări**: PostgreSQL 16 accesat prin `pg` (`Pool`), migrări SQL versionate în `migrations/*.sql` aplicate tranzacțional cu advisory lock (`pg_advisory_lock`) și urmărite în tabela `schema_migrations`; script de seed idempotent pentru cele 4 roluri (`admin`, `supervizor`, `agent`, `vizitator`) cu parole citite exclusiv din variabile de mediu (`SEED_*_PASSWORD`).
- **Autentificare & Securitate**: Parole hash-uite cu `node:crypto` `scrypt` + salt aleatoriu + `timingSafeEqual` (zero dependențe native); sesiuni server-side în PostgreSQL cu token opac aleatoriu hash-uit cu `HMAC-SHA256(SESSION_SECRET, rawToken)`; cookie `p48_session` (`HttpOnly`, `SameSite=Lax`, `Secure` în `NODE_ENV=production`); refuz strict de pornire fără `SESSION_SECRET` (minim 32 caractere în producție), fără fallback hardcodat.
- **Deploy & Procese (Railway)**: Dockerfile multi-stage (`builder` -> `runner` non-root `USER node`). Serviciul `web` rulează prin `CMD` secvența `migrate -> seed -> exec node dist/server.js`; serviciul `worker` folosește aceeași imagine cu comanda `npm run worker` (heartbeat + curățare sesiuni expirate, extensibil pentru timeout prezență/SLA/email).
- **CI (GitHub Actions)**: `.github/workflows/ci.yml` cu container real `postgres:16`, rulează lint (`eslint` + `tsc --noEmit`), teste (`vitest`), build (`npm run build`), `npm audit --omit=dev` și `python3 docs/agents/tools/ledger-lint.py`.

### 4. Consecințe
- Necesită configurarea variabilelor de mediu în Railway (`DATABASE_URL`, `SESSION_SECRET`, `SEED_*_PASSWORD`) înainte de primul deploy.
- Testele de integrare au nevoie de o instanță PostgreSQL 16 (furnizată de `docker-compose.yml` local și `services.postgres` în GitHub Actions).
- Fiecare modul viitor își va adăuga propria migrare SQL incrementală (`002_*.sql`, etc.) și contractele în `docs/agents/CONTRACTS.md`.

---

## D-002: Transport real-time (WebSocket nativ `ws` + persistență PostgreSQL) și Widget Embeddable izolat (Shadow DOM + allowlist per workspace)

- **Data**: 2026-12-07
- **Status**: approved
- **Autor**: Agent AI / Echipa P48

### 1. Context
Pentru pornirea pilotului live de minim 10 zile pe `https://app-camin-rehearsal.vercel.app` cu 2 agenți reali (`INTERVIEW.md`), Modulul 1 + Widget MVP trebuie să acopere conversații persistente în timp real (inclusiv mesaje trimise când agenții sunt offline), prioritizare (`urgentă`, `normală`, `scăzută`), răspunsuri rapide (`canned_responses`), widget încorporabil `<script>` sub 50 KB (`REQ-M01`, `REQ-T03`) și dashboard de agenți (`REQ-M03`, `REQ-M04`, `REQ-T01`, `REQ-W01`).

### 2. Alternative Analizate
- **Opțiunea A (Aleasă)**: **WebSocket nativ (`ws`) atașat pe serverul HTTP Fastify (`/ws`) cu persistență tranzacțională în PostgreSQL (`seq` monotonic per conversație + deduplicare pe `client_msg_id`), reconectare cu backoff + `chat:sync` și fallback REST**, combinat cu **widget JS self-contained livrat la `GET /widget.js` (<50 KB), izolat în Shadow DOM (`attachShadow`), persistare sesiune vizitator în `localStorage` și validare strictă `Origin` / `workspaceKey` pe CORS + WS upgrade**.
- **Opțiunea B (Respinsă)**: Socket.IO — adaugă dependențe noi și ~50 KB la client, depășind bugetul widget `<50 KB` (`REQ-T03`).
- **Opțiunea C (Respinsă)**: Polling HTTP simplu + CSS global fără Shadow DOM — latență mare și risc de coliziune CSS cu aplicația gazdă Vercel.

### 3. Decizia Adoptată
- **Transport real-time (`/ws`)**: Upgrade HTTP nativ via `ws` (`noServer: true`). Agenții se autentifică prin cookie-ul `p48_session` (`admin` | `supervizor` | `agent`); vizitatorii se autentifică prin `workspaceKey`, `visitorToken` și `conversationId` + verificarea header-ului `Origin`. Fiecare mesaj este scris tranzacțional în PostgreSQL cu `seq` monotonic per conversație și unicitate pe `(conversation_id, client_msg_id)` pentru deduplicare. Reconectarea rulează backoff exponențial și sincronizare `chat:sync` (`afterSeq`), iar trimiterea are fallback automat pe REST (`POST /api/widget/conversations/:id/messages`).
- **Widget izolat (`GET /widget.js`)**: Tag `<script src=".../widget.js" data-workspace-key="camin-pilot"></script>`, montat în `#p48-chat-root` cu `attachShadow({ mode: "open" })` (CSS complet izolat de pagina gazdă). Persistă `{ visitorToken, conversationId, lastSeq }` în `localStorage` sub cheia `p48_widget:<workspaceKey>` pentru reluarea istoricului la refresh.
- **Allowlist origini per workspace**: Tabela `workspaces` stochează `allowed_origins` (pre-populat pentru `camin-pilot` cu `https://app-camin-rehearsal.vercel.app`, `http://localhost:*`, `http://127.0.0.1:*`), aplicat atât pe CORS/REST (`/api/widget/*`), cât și pe handshake-ul WebSocket `/ws`.

### 4. Consecințe
- Migrarea incrementală `migrations/002_conversations_and_widget.sql` adaugă `workspaces`, `workspace_members`, `conversations`, `messages` și `canned_responses`.
- Seed-ul adaugă workspace-ul `camin-pilot`, al doilea agent (`agent2@camin.local`) și cele 3 șabloane FAQ/canned responses din `INTERVIEW.md`.
- Orice origin neautorizat primește `403 Forbidden` fără headere CORS pe REST și refuz `403` la upgrade-ul WS.

---

## D-003: Coordonare multi-agent — prezență, limită conversații simultane, claim exclusiv, transfer și note interne

- **Data**: 2026-12-10
- **Status**: approved
- **Autor**: Agent AI / Echipa P48

### 1. Context
Pentru a preveni suprapunerea celor 2 agenți reali în pilot (`agent@p48.local` și `agent2@camin.local`) și a respecta cerințele `REQ-M03` și `REQ-M04`, consola trebuie să suporte status de prezență (`online` / `ocupat` / `pauză`), limită de conversații active simultane per agent, preluare exclusivă (`claim`), transfer între agenți/categorii, note interne izolate de vizitator și variabile dinamice în răspunsurile rapide (`{{agent_name}}`, `{{category}}`).

### 2. Alternative Analizate
- **Opțiunea A (Aleasă)**: **Stare persistentă în PostgreSQL (`workspace_members.presence_status`, `workspace_members.max_concurrent_chats`, `conversations.assigned_agent_id`, `messages.sender_type = 'internal_note'`)** cu verificare tranzacțională la `claim` / `transfer` / trimitere mesaj public și filtrare strictă a notelor interne atât în interogările widget REST, cât și în difuzarea WebSocket către vizitatori.
- **Opțiunea B (Respinsă)**: Stocarea prezenței și a blocării conversației doar în memorie (`Map` în procesul Node.js) — se pierde la restart și nu poate fi testată/garantată atomic în PostgreSQL.

### 3. Decizia Adoptată
- **Prezență & limită simultană (`workspace_members`)**: Fiecare membru are `presence_status` (`'online' | 'ocupat' | 'pauză'`, default `'online'`) și `max_concurrent_chats` (default `3`).
- **Claim exclusiv & transfer (`conversations.assigned_agent_id`)**: Preluarea (`POST /api/conversations/:id/claim`) este atomică în tranzacție SQL: verifică să nu fie preluată deja de alt agent (`409 Conflict`) și ca agentul curent să nu depășească `max_concurrent_chats` (`409 Conflict`). Alt agent nu poate trimite mesaj public peste o conversație preluată de coleg (`409 Conflict`) fără transfer explicit (`POST /api/conversations/:id/transfer`).
- **Note interne (`sender_type = 'internal_note'`)**: Mesajele de tip `internal_note` sunt excluse din `GET /api/widget/conversations/:id/messages`, din `POST /api/widget/conversations` (reluare conversație) și din evenimentele WS `chat:sync` / `message:new` trimise către socket-urile de tip `visitor`.
- **Variabile în răspunsuri rapide**: `canned_responses` suportă substituția dinamică `{{agent_name}}` și `{{category}}` la inserare/trimitere din consola de agenți.

### 4. Consecințe
- Migrarea incrementală `migrations/003_agent_presence_and_notes.sql` extinde `workspace_members`, asigură `assigned_agent_id` + index pe `conversations` și actualizează constrângerea `CHECK` pe `messages.sender_type`.
- Teste automate pe PostgreSQL verifică exclusivitatea claim-ului, limita de conversații simultane, transferul și izolarea completă a notelor interne față de `/api/widget/*`.

---

## D-004: Rutare pură (departament/încărcare), coadă FIFO prioritară și estimare timp de așteptare din istoric

- **Data**: 2026-12-10
- **Status**: approved
- **Autor**: Agent AI / Echipa P48

### 1. Context
Pentru cerințele `REQ-M05`, `REQ-T04`, `REQ-W03` și `REQ-W04`, atribuirea conversațiilor noi și ordonarea cozii de așteptare trebuie să fie complet deterministe, fără efecte secundare în nucleul de decizie (`router.ts`), cu fallback în coadă FIFO prioritară (revenirile aceluiași vizitator și paginile prioritare/checkout au prioritate) și estimare a timpului de așteptare învățată din istoricul real din PostgreSQL.

### 2. Alternative Analizate
- **Opțiunea A (Aleasă)**: **Funcție pură `routeConversation` în `src/chat/router.ts` (zero I/O) + competențe `skills` pe `workspace_members` + timestamp `first_agent_response_at` pe `conversations`**. Permite testarea unitară instantanee a tuturor regulilor de rutare/coadă și calculul estimării din timpii reali de prim răspuns din PostgreSQL, fără a expune date interne ale agenților către `/api/widget/*`.
- **Opțiunea B (Respinsă)**: Logică de rutare amestecată cu interogări SQL ad-hoc și timp estimat hardcodat — imposibil de testat ca funcție pură (`REQ-T04`) și nu respectă `REQ-W04`.

### 3. Decizia Adoptată
- **Funcție pură (`src/chat/router.ts`)**: `inferDepartmentFromContext`, `isPriorityPage`, `sortQueueEntries`, `estimateWaitTimeSeconds` și `routeConversation` operează exclusiv pe structuri de date imutabile, fără apeluri DB/rețea.
- **Rutare pe departament și încărcare**: Se selectează agenții cu `presenceStatus === 'online'` și `activeConversationsCount < maxConcurrentChats`. Dacă departamentul este identificat și există agenți eligibili cu competența respectivă (`skills`), aceștia au prioritate; altfel fallback pe orice agent eligibil; alegerea finală se face pe încărcarea minimă (`activeConversationsCount / maxConcurrentChats`, tie-break determinist).
- **Coadă FIFO prioritară (`REQ-W03`)**: Dacă niciun agent nu este eligibil, conversația intră în coadă ordonată după scor de prioritate (`urgentă` > `normală` > `scăzută`, plus boost pentru `isReturningVisitor` și pagini prioritare `/checkout`, `/plata`, `/urgente`, `/rezervari`), iar la egalitate strict FIFO (`createdAtMs ASC`).
- **Estimare din istoric (`REQ-W04`)**: `estimateWaitTimeSeconds` calculează media ponderată pe recență din timpii reali (`first_agent_response_at - created_at`) ai ultimelor conversații din PostgreSQL, scalată cu poziția în coadă.
- **Izolare widget**: Răspunsul `/api/widget/*` expune doar `{ queued, queuePosition, estimatedWaitSeconds, category }`, niciodată ID-uri, nume, email-uri sau încărcări ale agenților.

### 4. Consecințe
- Migrarea `migrations/004_routing_and_queue.sql` adaugă `workspace_members.skills` (`TEXT[]`) și `conversations.first_agent_response_at` (`TIMESTAMPTZ`).

---

## D-005: Tichete offline (`offline_ticket`) și serviciu de email SMTP + outbox persistat în PostgreSQL

- **Data**: 2026-12-10
- **Status**: approved
- **Autor**: Agent AI / Echipa P48

### 1. Context
Conform `REQ-M06` și `REQ-D04`, când niciun agent nu este `online`, vizitatorul trebuie să poată trimite un tichet offline cu adresa sa de email și să primească confirmare pe email, iar când un agent răspunde din `/dashboard` la acel tichet, răspunsul trebuie trimis automat pe email către vizitator.

### 2. Alternative Analizate
- **Opțiunea A (Aleasă)**: **Client SMTP nativ Node.js (`net`/`tls`) configurabil din `.env` (`SMTP_*`) + tabelă `email_outbox` în PostgreSQL ca fallback determinist când SMTP nu este configurat**. Zero dependențe externe noi, zero vulnerabilități suplimentare la `npm audit`, auditabilitate completă în DB și testabilitate deterministă fără server SMTP extern.
- **Opțiunea B (Respinsă)**: Adăugarea `nodemailer` + mock-uri în memorie — introduce dependențe externe și nu persistă email-urile în DB în lipsa SMTP.

### 3. Decizia Adoptată
- **Status `offline_ticket` & `visitor_email`**: `conversations.status` acceptă `'open' | 'offline_ticket' | 'resolved'`, iar `conversations.visitor_email` stochează adresa de email validată strict (blocând `\r`, `\n`, `\0` — anti header-injection).
- **Widget & Bootstrap**: `GET /api/widget/bootstrap` expune `isOffline` (`onlineAgentsCount === 0`); când `isOffline === true`, widget-ul afișează formularul offline (email + mesaj) și apelează `POST /api/widget/offline-tickets` (protejat cu rate-limit și CORS/Origin allowlist).
- **Email automat la confirmare și răspuns agent**: Crearea tichetului trimite email `ticket_confirmation`; răspunsul public al agentului din `/dashboard` (`POST /api/conversations/:id/messages`, exclus `internal_note`) către un `offline_ticket` cu `visitorEmail` trimite automat email `agent_reply`.

### 4. Consecințe
- Migrarea `migrations/006_offline_tickets_and_email.sql` actualizează `conversations_status_check`, adaugă `visitor_email` și creează tabela `email_outbox`.
