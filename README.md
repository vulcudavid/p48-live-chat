# P48 · Live chat de suport cu consolă de agenți

Widget de chat încorporabil printr-un singur tag `<script>`, izolat în Shadow DOM (`< 50 KB`), cu transport în timp real prin WebSocket (`/ws`), persistență tranzacțională în PostgreSQL 16 și consolă multi-agent (`/dashboard`) pentru preluare exclusivă, transfer, note interne și răspunsuri rapide.

---

## 1. Variabilele proiectului (P48)

1. **Site real și agenți din pilot**:
   - **Aplicație pilot:** `https://app-camin-rehearsal.vercel.app` (management resurse cămin studențesc)
   - **Agenți reali (minim 2):** `agent@p48.local` (autorul P48) și `agent2@camin.local` (administratorul aplicației de cămin) — detalii în [`INTERVIEW.md`](./INTERVIEW.md) și [`PILOT.md`](./PILOT.md).
2. **Categorii / competențe și prioritizare**:
   - Categorii extrase din interviu: `Echipamente de rezervat` (mașini de spălat/uscat), `Consumabile` (becuri arse, detergent), `Obiecte generale` (uși, geamuri, toalete).
   - Niveluri de prioritate la preluare: `urgentă`, `normală`, `scăzută`.
3. **Praguri SLA**:
   - Urmărirea automată a timpului de prim răspuns și rezolvare, cu alerte către supervizor (`REQ-M08`, în curs de implementare).

---

## 2. Pornire locală în 5 minute

### Cerințe
- Node.js 22 LTS (`>=20.0.0`)
- Docker & Docker Compose (pentru PostgreSQL 16)

### Pași
1. **Pornește baza de date PostgreSQL 16**:
   ```bash
   docker compose up -d
   ```
2. **Configurează variabilele de mediu**:
   ```bash
   cp .env.example .env
   ```
   Variabilele din [`.env.example`](./.env.example):
   - `NODE_ENV`: mediul de rulare (`development` / `production` / `test`).
   - `PORT`: portul serverului HTTP/WebSocket (implicit `3000`).
   - `DATABASE_URL`: string-ul de conexiune PostgreSQL (implicit `postgresql://postgres:postgrespassword@localhost:5432/p48_dev`).
   - `SESSION_SECRET`: secret pentru semnarea sesiunilor (`HMAC-SHA256`), minim 32 caractere în producție (fără fallback hardcodat).
   - `SEED_ADMIN_PASSWORD`, `SEED_SUPERVISOR_PASSWORD`, `SEED_AGENT_PASSWORD`, `SEED_VISITOR_PASSWORD`: parolele inițiale pentru conturile de seed (plus `SEED_AGENT2_PASSWORD` opțional pentru al doilea agent din pilot).
   - `LOGIN_RATE_LIMIT_MAX`: limita de încercări pe minut pe `POST /api/auth/login` (implicit `10`).
   - `WORKER_INTERVAL_MS`: intervalul de rulare al worker-ului de fundal în ms (implicit `60000`).

3. **Instalează dependențele, compilează, rulează migrările și seed-ul**:
   ```bash
   npm install
   npm run build
   npm run migrate
   npm run seed
   ```
4. **Pornește aplicația**:
   ```bash
   npm start
   ```
   Opțional, într-un terminal separat, pornește worker-ul:
   ```bash
   npm run worker
   ```
5. **Rulează suita de teste și verificările**:
   ```bash
   npm run lint
   npm run typecheck
   npm test
   python3 docs/agents/tools/ledger-lint.py
   ```

---

## 3. Arhitectură

```mermaid
flowchart LR
  Host["Site gazda (Vercel / Demo)"] -->|"script /widget.js (<50 KB, Shadow DOM)"| Widget["Widget Vizitator"]
  Widget -->|"REST /api/widget/* (Origin allowlist)"| Fastify["Server Fastify v5 + WS (/ws)"]
  Widget <-->|"WebSocket /ws (chat:send, chat:sync)"| Fastify
  Dashboard["Consola Agenti (/dashboard)"] <-->|"REST /api/conversations/* + /api/agents* + WS"| Fastify
  Fastify -->|"pg Pool (tranzactional, seq monotonic)"| PG[("PostgreSQL 16")]
  Worker["Worker fundal (npm run worker)"] -->|"curatare sesiuni / job-uri"| PG
```

Detalii complete în [`docs/agents/ARCHITECTURE.md`](./docs/agents/ARCHITECTURE.md), [`docs/agents/CONTRACTS.md`](./docs/agents/CONTRACTS.md) și [`docs/API.md`](./docs/API.md).

---

## 4. Stadiul actual al cerințelor

Sursă oficială: [`docs/REQUIREMENTS.md`](./docs/REQUIREMENTS.md).

- **`DONE`**:
  - `REQ-M10`: Roluri și control acces (`vizitator`, `agent`, `supervizor`, `admin`), sesiuni server-side + Railway live.
  - `REQ-M03`: Consola de agenți — prezență (`online` / `ocupat` / `pauză`), limită de conversații simultane și preluare exclusivă (`claim`).
  - `REQ-M04`: Consola de agenți — răspunsuri predefinite cu variabile (`{{agent_name}}`, `{{category}}`), note interne izolate de vizitator și transfer între agenți/categorii.
  - `REQ-D05`: Interviu complet cu administratorul aplicației pilot în [`INTERVIEW.md`](./INTERVIEW.md) + dovezi screenshot.
- **`IN_PROGRESS`**:
  - `REQ-M01` (widget `<script>` cu identificare și istoric), `REQ-T01` (WS reconectare/resincronizare), `REQ-T03` (izolare Shadow DOM `<50 KB`, CSP-friendly), `REQ-W01` (ordonare `seq` și deduplicare `client_msg_id`).
- **`TODO` (urmează)**:
  - `REQ-M02` (typing indicator, livrare/citire, fișiere), `REQ-M05` & `REQ-T04` (rutare pură pe competențe/încărcare + fallback coadă), `REQ-M06` & `REQ-D04` (tichete offline + email), `REQ-M07` (transcrieri email, evaluare, căutare), `REQ-M08` (SLA & alerte), `REQ-M09` (analize FAQ/ore de vârf/abandon), `REQ-T02` & `REQ-W02` & `REQ-D03` (timeout prezență agent cu timp simulat + preluare fără pierdere context), `REQ-W03` & `REQ-W04` (coadă FIFO cu prioritate + estimare așteptare din istoric), `REQ-D01` (finalizare 10 zile pilot), `REQ-D02` (extindere la minim 6 teste ordonare/deduplicare).
